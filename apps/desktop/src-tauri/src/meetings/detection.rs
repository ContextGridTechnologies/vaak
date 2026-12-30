//! Match known call routes and controls. Keep only an ephemeral correlation key.
use super::{MeetBrowser, Provider};
use std::{
    hash::{BuildHasher, RandomState},
    sync::OnceLock,
};

// Diagnostic fields are deliberately separate from window handles and call keys.
// Only fixed labels, supported applications and timing leave the detector.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct ScanTrace {
    pub stage: &'static str,
    pub browser: Option<MeetBrowser>,
    pub provider: Option<Provider>,
    pub tracked: bool,
    pub warmed: bool,
}

pub(super) enum Observation {
    Active {
        provider: Provider,
        browser: Option<MeetBrowser>,
        // Only the strict key may authorize or continue a capture. The
        // surface also survives a redraw of the Leave button.
        key: u64,
        scope: u64,
        window: isize,
    },
    Ended {
        browser: Option<MeetBrowser>,
        key: u64,
    },
    Other {
        browser: MeetBrowser,
    },
    Lobby,
    Unknown,
}

#[derive(PartialEq)]
pub(super) enum Page {
    Call(Provider, u64),
    Other,
}

pub(super) type Surface = (isize, u32, isize);

pub(super) fn fingerprint(value: impl std::hash::Hash) -> u64 {
    static SALT: OnceLock<RandomState> = OnceLock::new();
    SALT.get_or_init(RandomState::new).hash_one(value)
}

fn digits(id: &str, lengths: std::ops::RangeInclusive<usize>) -> bool {
    lengths.contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
}

fn teams_route(path: &str) -> bool {
    match path
        .trim_end_matches('/')
        .split('/')
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["meet", id] => digits(id, 9..=20),
        ["l", "meetup-join", thread, "0"] => {
            let thread = thread.to_ascii_lowercase();
            (thread.starts_with("19%3ameeting_") || thread.starts_with("19:meeting_"))
                && (thread.ends_with("%40thread.v2") || thread.ends_with("@thread.v2"))
        }
        // Guest and signed-in web clients may replace the original join link.
        ["light-meetings", "launch"] | ["v2"] => true,
        _ => false,
    }
}

fn zoom_route(host: &str, path: &str) -> bool {
    let zoom = host == "zoom.us"
        || host.strip_suffix(".zoom.us").is_some_and(|prefix| {
            prefix.split('.').all(|part| {
                !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        });
    zoom && match path
        .trim_end_matches('/')
        .split('/')
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["wc", id, "join" | "start"] | ["wc", "join" | "start", id] | ["wc", id] => {
            digits(id, 9..=11)
        }
        _ => false,
    }
}

pub(super) fn page(raw: &str, surface: Surface) -> Option<Page> {
    let path = raw.split(['?', '#']).next()?;
    if let Some((host, route)) = path
        .strip_prefix("https://")
        .and_then(|url| url.split_once('/'))
    {
        let provider = match host {
            "meet.google.com" => {
                if route.len() != 12
                    || !route.bytes().enumerate().all(|(i, b)| {
                        if i == 3 || i == 8 {
                            b == b'-'
                        } else {
                            b.is_ascii_lowercase()
                        }
                    })
                {
                    return None;
                }
                Some(Provider::Meet)
            }
            "teams.microsoft.com" | "teams.live.com" | "teams.cloud.microsoft"
                if teams_route(route) =>
            {
                Some(Provider::Teams)
            }
            _ if zoom_route(host, route) => Some(Provider::Zoom),
            _ => None,
        };
        if let Some(provider) = provider {
            let host = host.strip_prefix("www.").unwrap_or(host);
            return Some(Page::Call(
                provider,
                fingerprint((provider, surface, host, route)),
            ));
        }
    }
    if !path.contains("://") {
        return None;
    }
    let url = tauri::Url::parse(path).ok()?;
    (matches!(url.scheme(), "http" | "https" | "chrome" | "edge")
        && url.host_str()?.trim_end_matches('.') != "meet.google.com")
        .then_some(Page::Other)
}

pub(super) const LEAVE: &[&str] = &["Leave call", "कॉल छोड़ें", "कॉल छोड़ें"];
const REJOIN: &str = "Rejoin";
const HOME: &str = "Return to home screen";
const JOIN: &[&str] = &[
    "Join now",
    "Ask to join",
    "Join",
    "Join meeting",
    "Join Meeting",
    "Join audio",
    "Join Audio",
];

impl Provider {
    pub(super) fn leave(self) -> &'static [&'static str] {
        match self {
            Self::Meet => LEAVE,
            Self::Teams => &[
                "Leave",
                "Leave call",
                "Leave meeting",
                "Hang up",
                "Leave (Ctrl+Shift+H)",
                "Hang up (Ctrl+Shift+H)",
            ],
            Self::Zoom => &[
                "Leave",
                "End",
                "Leave meeting",
                "End meeting",
                "Leave Meeting",
                "End Meeting",
                "Leave (Alt+Q)",
                "End (Alt+Q)",
                "Leave Meeting (Alt+Q)",
                "End Meeting (Alt+Q)",
            ],
        }
    }

    fn microphone(self) -> &'static [&'static str] {
        match self {
            Self::Meet => &[],
            Self::Teams => &[
                "Mute",
                "Unmute",
                "Mute mic",
                "Unmute mic",
                "Mute microphone",
                "Unmute microphone",
                "Mute (Ctrl+Shift+M)",
                "Unmute (Ctrl+Shift+M)",
                "Mute mic (Ctrl+Shift+M)",
                "Unmute mic (Ctrl+Shift+M)",
            ],
            Self::Zoom => &[
                "Mute",
                "Unmute",
                "Mute audio",
                "Unmute audio",
                "Mute my audio",
                "Unmute my audio",
                "Mute My Audio",
                "Unmute My Audio",
                "Mute (Alt+A)",
                "Unmute (Alt+A)",
                "Mute My Audio (Alt+A)",
                "Unmute My Audio (Alt+A)",
                "Mute my audio (Alt+A)",
                "Unmute my audio (Alt+A)",
            ],
        }
    }

    pub(super) fn labels(self) -> impl Iterator<Item = &'static str> {
        let lobby = if self == Self::Meet { &JOIN[..2] } else { JOIN };
        self.leave()
            .iter()
            .chain(self.microphone())
            .chain(lobby)
            .copied()
            .chain([REJOIN, HOME])
    }
}

pub(super) fn decide(
    provider: Provider,
    browser: Option<MeetBrowser>,
    window: isize,
    scope: u64,
    leave_id: Option<&[i32]>,
    matches: &[String],
) -> Observation {
    let active = |key| Observation::Active {
        provider,
        browser,
        window,
        key,
        scope,
    };
    match matches {
        [name] if JOIN.contains(&name.as_str()) => Observation::Lobby,
        [one]
            if provider == Provider::Meet && browser.is_some() && LEAVE.contains(&one.as_str()) =>
        {
            active(scope)
        }
        [a, b]
            if provider == Provider::Meet
                && ((a == REJOIN && b == HOME) || (b == REJOIN && a == HOME)) =>
        {
            Observation::Ended {
                browser,
                key: scope,
            }
        }
        [a, b] if provider != Provider::Meet => {
            let pair = |exit: &str, mic: &str| {
                provider.leave().contains(&exit) && provider.microphone().contains(&mic)
            };
            let Some(id) = leave_id.filter(|id| !id.is_empty()) else {
                return Observation::Unknown;
            };
            if pair(a, b) || pair(b, a) {
                active(fingerprint((scope, id)))
            } else {
                Observation::Unknown
            }
        }
        [label] if label == REJOIN && provider != Provider::Meet => Observation::Ended {
            browser,
            key: scope,
        },
        _ => Observation::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn teams_and_zoom_join_surfaces_are_recognized() {
        for url in [
            "https://teams.microsoft.com/meet/1234567891234?p=example",
            "https://teams.live.com/meet/1234567891234",
            "https://teams.microsoft.com/l/meetup-join/19%3ameeting_123%40thread.v2/0",
            "https://teams.microsoft.com/light-meetings/launch?anon=true",
            "https://teams.microsoft.com/v2/",
            "https://teams.cloud.microsoft/v2/?meetingjoin=true",
            "https://app.zoom.us/wc/12345678901/join?pwd=example",
            "https://us02web.zoom.us/wc/123456789/start",
            "https://zoom.us/wc/join/1234567890",
        ] {
            assert!(
                matches!(
                    page(url, (1, 2, 3)),
                    Some(Page::Call(Provider::Teams | Provider::Zoom, _))
                ),
                "{url}"
            );
        }
    }

    #[test]
    fn reject_impersonation_and_non_call_pages() {
        let surface = (1, 2, 3);
        for url in [
            "http://teams.microsoft.com/meet/1234567890",
            "https://teams.microsoft.com/",
            "https://teams.live.com/calendar",
            "https://teams.microsoft.com/login",
            "https://teams.microsoft.com.evil.test/v2/",
            "https://teams.cloud.microsoft.example.test/v2/",
            "https://teams.microsoft.com@fake.test/v2/",
            "https://fake.test/?next=https://teams.microsoft.com/v2/",
            "https://teams.live.com/meet/abcd",
            "https://teams.microsoft.com/l/meetup-join/fake/0",
            "https://zoom.us/",
            "https://zoom.us/j/123456789",
            "https://zoom.us/wc/123/start",
            "https://notzoom.us/wc/123456789/join",
            "https://zoom.us.evil.test/wc/123456789/join",
            "https://x@foo.zoom.us/wc/123456789/join",
            "https://zoom.us/wc/123456789/join/more",
        ] {
            assert!(!matches!(page(url, surface), Some(Page::Call(..))), "{url}");
        }
        let zoom = page("https://zoom.us/wc/123456789/join", surface);
        assert!(matches!(zoom, Some(Page::Call(Provider::Zoom, _))));
        assert!(zoom == page("https://zoom.us/wc/123456789/join?pwd=a", surface));
        assert!(zoom != page("https://zoom.us/wc/223456789/join", surface));
        assert!(zoom != page("https://teams.microsoft.com/meet/123456789", surface));
    }

    #[test]
    fn teams_and_zoom_require_unambiguous_in_call_controls() {
        for provider in [Provider::Teams, Provider::Zoom] {
            for browser in [Some(MeetBrowser::Edge), None] {
                let classify = |labels: &[&str]| {
                    decide(
                        provider,
                        browser,
                        1,
                        2,
                        Some(&[17]),
                        &labels.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                    )
                };
                for mic in ["Mute", "Unmute", provider.microphone()[3]] {
                    for pair in [["Leave", mic], [mic, "Leave"]] {
                        assert!(
                            matches!(classify(&pair),Observation::Active{provider:p,browser:b,..} if p==provider && b==browser)
                        );
                    }
                }
                for bad in [
                    &[][..],
                    &["Mute"],
                    &["Leave"],
                    &["Leave", "Join now"],
                    &["Mute", "Unmute"],
                    &["Leave", "Leave"],
                    &["Mute", "Leave", "Join"],
                    &["Mute", "Leave", "Unmute"],
                ] {
                    assert!(!matches!(classify(bad), Observation::Active { .. }));
                }
                assert!(matches!(classify(&["Join now"]), Observation::Lobby));
                assert!(matches!(
                    classify(&[REJOIN]),
                    Observation::Ended { key: 2, .. }
                ));
            }
        }
        assert!(matches!(
            decide(
                Provider::Zoom,
                None,
                1,
                2,
                Some(&[17]),
                &["End".into(), "Unmute (Alt+A)".into()]
            ),
            Observation::Active { .. }
        ));
        assert!(!matches!(
            decide(
                Provider::Teams,
                None,
                1,
                2,
                Some(&[17]),
                &["End".into(), "Unmute (Alt+A)".into()]
            ),
            Observation::Active { .. }
        ));
    }

    #[test]
    fn a_missing_or_empty_leave_control_id_cannot_confirm_a_teams_or_zoom_call() {
        for provider in [Provider::Teams, Provider::Zoom] {
            for id in [None, Some(&[][..])] {
                assert!(matches!(
                    decide(provider, None, 1, 2, id, &["Leave".into(), "Mute".into()]),
                    Observation::Unknown
                ));
            }
        }
    }

    #[test]
    fn exact_meet_route_and_ephemeral_correlation() {
        let url = "https://meet.google.com/abc-defg-hij";
        let key = page(url, (1, 2, 3));
        assert!(matches!(key, Some(Page::Call(Provider::Meet, _))));
        assert!(page(&format!("{url}?authuser=0#fragment"), (1, 2, 3)) == key);
        assert!(page(&format!("{url}#fragment"), (1, 2, 3)) == key);
        assert!(
            page(url, (2, 2, 3)) != key
                && page(url, (1, 3, 3)) != key
                && page(url, (1, 2, 4)) != key
        );
        assert!(page("https://meet.google.com/abc-defg-hik", (1, 2, 3)) != key);
        for bad in [
            "http://meet.google.com/abc-defg-hij",
            "https://meet.google.com/",
            "https://meet.google.com.evil.test/abc-defg-hij",
            "https://meet.google.com@other.test/abc-defg-hij",
            "https://meet.google.com/abc-defg-hij/",
            "https://meet.google.com/abc-defg-hij/more",
            "https://meet.google.com/abc-1efg-hij",
            "https://meet.google.com/abc-defg-hi",
            "https://meet.google.com/abc%2Ddefg-hij",
            "https://other.test/?https://meet.google.com/abc-defg-hij",
        ] {
            assert!(!matches!(
                page(bad, (1, 2, 3)),
                Some(Page::Call(Provider::Meet, _))
            ));
        }
        assert!(matches!(
            page("https://example.test/", (1, 2, 3)),
            Some(Page::Other)
        ));
        assert!(page("", (1, 2, 3)).is_none());
    }

    #[test]
    fn reject_ambiguous_controls_and_require_both_post_leave_buttons() {
        let classify = |labels: &[&str]| {
            decide(
                Provider::Meet,
                Some(MeetBrowser::Chrome),
                1,
                2,
                None,
                &labels.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            )
        };
        for leave in LEAVE {
            assert!(matches!(
                classify(&[leave]),
                Observation::Active {
                    window: 1,
                    key: 2,
                    ..
                }
            ));
        }
        for join in ["Join now", "Ask to join"] {
            assert!(matches!(classify(&[join]), Observation::Lobby));
        }
        for bad in [
            &[][..],
            &[REJOIN],
            &[HOME],
            &["Leave call", "Leave call"],
            &["Join now", "Leave call"],
            &[REJOIN, "Leave call"],
        ] {
            assert!(matches!(classify(bad), Observation::Unknown));
        }
        assert!(matches!(
            classify(&[HOME, REJOIN]),
            Observation::Ended { key: 2, .. }
        ));
    }
}
