// Synthetic audit only. The only target is this program's own process tree.
// No microphone, disk audio, endpoint loopback or arbitrary PID parameter.
#define NOMINMAX
#define NTDDI_VERSION 0x0A00000C
#include <windows.h>
#include <wrl.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <audiopolicy.h>
#include <endpointvolume.h>
#include <cmath>
#include <cstdio>
#include <algorithm>
#include <vector>
using namespace Microsoft::WRL;
#define CHECK(call) do { HRESULT hr_=(call); if (FAILED(hr_)) { fprintf(stderr, "%s line %d: 0x%08lX\n", #call,__LINE__,hr_); return 2; } } while(0)
struct Activated final : RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler, FtmBase> {
    HANDLE event = CreateEvent(nullptr, FALSE, FALSE, nullptr);
    HRESULT status = E_FAIL;
    ComPtr<IAudioClient> client;
    ~Activated() { CloseHandle(event); }
    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        ComPtr<IUnknown> result;
        HRESULT activation;
        status = op->GetActivateResult(&activation, &result);
        if (SUCCEEDED(status)) status = activation;
        if (SUCCEEDED(status)) status = result.As(&client);
        SetEvent(event);
        return S_OK;
    }
};
constexpr double tau=6.283185307179586;
constexpr int rate=48000;
// Detect each frequency using short Hann windows. Amplitude in PCM16 peak units.
double peak(const std::vector<short>& x, int hz) {
    double best=0;
    constexpr int width=2400;
    for (int j=0;j+width<=int(x.size());j+=width/2) {
        double a=0,b=0;
        for(int k=0;k<width;k++){
            double v=x[j+k]*(.5-.5*cos(tau*k/width));
            a+=v*cos(tau*k*hz/rate); b+=v*sin(tau*k*hz/rate);
        }
        best=std::max(best, 4*hypot(a,b)/width);
    }
    return best;
}
int main(int argc, char** argv) {
    if(argc!=3) return 1;
    const bool comm=strcmp(argv[1],"comm")==0;
    if(!comm && strcmp(argv[1],"other")!=0) return 1;
    const int hz=atoi(argv[2]);
    if(hz!=1000 && hz!=1740) return 1;
    CHECK(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
    auto ready=Make<Activated>();
    AUDIOCLIENT_ACTIVATION_PARAMS args{};
    args.ActivationType=AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    args.ProcessLoopbackParams.TargetProcessId=GetCurrentProcessId();
    args.ProcessLoopbackParams.ProcessLoopbackMode=PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT param{}; param.vt=VT_BLOB; param.blob={sizeof(args),reinterpret_cast<BYTE*>(&args)};
    ComPtr<IActivateAudioInterfaceAsyncOperation> op;
    CHECK(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &param,ready.Get(),&op));
    if(WaitForSingleObject(ready->event,5000)!=WAIT_OBJECT_0) return 3;
    CHECK(ready->status);
    WAVEFORMATEX fmt{WAVE_FORMAT_PCM,2,rate,rate*4,4,16,0};
    CHECK(ready->client->Initialize(AUDCLNT_SHAREMODE_SHARED,AUDCLNT_STREAMFLAGS_LOOPBACK,2000000,0,&fmt,nullptr));
    ComPtr<IAudioCaptureClient> in;
    CHECK(ready->client->GetService(IID_PPV_ARGS(&in)));
    ComPtr<IMMDeviceEnumerator> devices;
    ComPtr<IMMDevice> device;
    ComPtr<IAudioClient2> out;
    CHECK(CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&devices)));
    CHECK(devices->GetDefaultAudioEndpoint(eRender,eConsole,&device));
    CHECK(device->Activate(__uuidof(IAudioClient2),CLSCTX_ALL,nullptr,&out));
    AudioClientProperties props{}; props.cbSize=sizeof(props);
    props.eCategory=comm ? AudioCategory_Communications : AudioCategory_Other;
    CHECK(out->SetClientProperties(&props));
    GUID session{};
    CHECK(CoCreateGuid(&session));
    CHECK(out->Initialize(AUDCLNT_SHAREMODE_SHARED,AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,1000000,0,&fmt,&session));
    ComPtr<IAudioRenderClient> render;
    CHECK(out->GetService(IID_PPV_ARGS(&render)));
    ComPtr<IAudioSessionControl> ownSession;
    ComPtr<IAudioMeterInformation> meter;
    CHECK(out->GetService(IID_PPV_ARGS(&ownSession)));
    CHECK(ownSession.As(&meter));
    float sessionPeak=0;
    UINT32 capacity=0, sent=0;
    CHECK(out->GetBufferSize(&capacity));
    std::vector<short> x;
    x.reserve(2*rate);
    int silent=0, badTime=0, discontinuity=0, packets=0;
    UINT64 firstQpc=0,lastQpc=0;
    printf("ready\n"); fflush(stdout);
    if(getchar()!='g') return 4;
    CHECK(ready->client->Start());
    ULONGLONG start=GetTickCount64(),renderStart=0;
    // 600ms at -54 dBFS, faded ends. System volume and mute stay untouched.
    constexpr UINT32 toneFrames=rate*6/10;
    while(GetTickCount64()-start<1250){
        float current=0;
        CHECK(meter->GetPeakValue(&current));
        sessionPeak=std::max(sessionPeak,current);
        if (GetTickCount64()-start>=150 && sent<toneFrames) {
            UINT32 queued=0;
            CHECK(out->GetCurrentPadding(&queued));
            UINT32 count=std::min(capacity-queued,toneFrames-sent);
            if(count){
                BYTE* data=nullptr;
                CHECK(render->GetBuffer(count,&data));
                auto pcm=reinterpret_cast<short*>(data);
                for(UINT32 i=0;i<count;i++){
                    auto n=sent+i;
                    double env=std::min(1.,std::min(n,toneFrames-n)/960.);
                    pcm[2*i]=pcm[2*i+1]=short(round(64.*env*sin(tau*n*hz/rate)));
                }
                CHECK(render->ReleaseBuffer(count,0));
                if(!sent){CHECK(out->Start());renderStart=GetTickCount64();}
                sent+=count;
            }
        }
        for(;;) {
            UINT32 n=0;
            CHECK(in->GetNextPacketSize(&n));
            if(!n) break;
            BYTE* buf=nullptr;
            DWORD flags=0;
            UINT64 dev=0,qpc=0;
            CHECK(in->GetBuffer(&buf,&n,&flags,&dev,&qpc));
            if(!packets) firstQpc=qpc;
            lastQpc=qpc; packets++;
            if(flags&AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) badTime++;
            if(flags&AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) discontinuity++;
            bool mute=flags&AUDCLNT_BUFFERFLAGS_SILENT;
            if(mute) silent++;
            for(UINT32 i=0;i<n;i++) x.push_back(mute?0:reinterpret_cast<short*>(buf)[2*i]);
            CHECK(in->ReleaseBuffer(n));
        }
        Sleep(3);
    }
    UINT32 finalPadding=0;
    CHECK(out->GetCurrentPadding(&finalPadding));
    CHECK(out->Stop());
    CHECK(ready->client->Stop());
    printf("{\"render_session_peak\":%.7f,\"final_padding\":%u,",sessionPeak,finalPadding);
    printf("\"category\":\"%s\",\"hz\":%d,\"render_start_ms\":%llu,\"rendered_frames\":%u,\"captured_frames\":%zu,\"packets\":%d,\"silent_flags\":%d,\"bad_timestamps\":%d,\"discontinuity_flags\":%d,\"qpc_span_ms\":%.1f,\"own_peak\":%.4f,\"sibling_peak\":%.4f}\n",
        argv[1],hz,renderStart,sent,x.size(),packets,silent,badTime,discontinuity,(lastQpc-firstQpc)/10000.,peak(x,hz),peak(x,hz==1000?1740:1000));
    return 0;
}
