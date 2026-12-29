import { openVoiceMicrophone } from "@/hooks/voiceMicrophone";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { microphoneConstraints, type MicrophoneSelection } from "@/hooks/useMicrophoneSelection";
import { InputMeter } from "./InputMeter";

export function MicrophoneLevelCheck({ selection }: { selection: MicrophoneSelection }) {
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState("Test this input for five seconds.");
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!testing) return;
    let cancelled = false;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let interval: number | undefined;
    let timeout: number | undefined;

    async function measure() {
      const input = await openVoiceMicrophone(microphoneConstraints(selection));
      if (cancelled) {
        input.getTracks().forEach(track => track.stop());
        return;
      }
      stream = input;
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(input).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      setMessage("Speak to check the level.");
      interval = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        peak = Math.max(peak, rms);
        setLevel(Math.sqrt(rms * 4));
      }, 60);
      timeout = window.setTimeout(() => {
        setMessage(peak > 0.01 ? "Sound detected." : "Very quiet. Check your input or mute switch.");
        setTesting(false);
      }, 5000);
    }

    void measure().catch(() => {
      if (cancelled) return;
      setMessage("Couldn’t test this input. Check microphone access and try again.");
      setTesting(false);
    });
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      stream?.getTracks().forEach(track => track.stop());
      void context?.close();
    };
  }, [selection, testing]);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm font-semibold">Input level</p>
      <InputMeter level={testing ? level : 0} />
      <p role="status" className="min-h-10 text-sm text-muted-foreground">{message}</p>
      <Button
        type="button"
        size="sm"
        className="h-9"
        variant="outline"
        onClick={() => {
          setLevel(0);
          setMessage(testing ? "Test stopped." : "Opening microphone…");
          setTesting(!testing);
        }}
      >
        {testing ? "Stop test" : "Test microphone"}
      </Button>
    </div>
  );
}
