// The reminder notification's body in local time (A-5), through the crate's public API only.
// The zone and the clock are fixed here, so the result does not depend on the machine's.
//
// AC6 is this file passing under `cargo test`.

use chrono::{FixedOffset, TimeZone};
use coriven_tray_lib::poll;

/// 2026-12-05 09:00 at −6 h: a Saturday morning in a zone like Chicago's in winter.
fn now() -> chrono::DateTime<FixedOffset> {
    FixedOffset::west_opt(6 * 3600)
        .expect("a valid offset")
        .with_ymd_and_hms(2026, 12, 5, 9, 0, 0)
        .single()
        .expect("a single local time")
}

// AC6: a fire time on now's local date reads as the time alone
#[test]
fn ac6_a_fire_time_today_reads_due_and_the_local_time() {
    assert_eq!(poll::notification_body("2026-12-05T21:00:00.000Z", &now()), "Due 3:00 PM");
}

// AC6: a fire time on another local date reads with its weekday and date. The issue's example says
// "Sat Dec 6", but 2026-12-06 is a Sunday (2026-12-05 is the Saturday), so the weekday here is Sun.
#[test]
fn ac6_a_fire_time_on_another_day_reads_with_the_weekday_and_date() {
    assert_eq!(poll::notification_body("2026-12-06T21:00:00.000Z", &now()), "Due Sun Dec 6, 3:00 PM");
}

// AC6: "today" is now's local date, not UTC's
#[test]
fn ac6_the_day_is_the_local_date_not_utcs() {
    // 2026-12-06T03:30Z is still 2026-12-05 at −6 h.
    assert_eq!(poll::notification_body("2026-12-06T03:30:00.000Z", &now()), "Due 9:30 PM");
}

// AC6: a fire time that does not parse falls back to the raw string
#[test]
fn ac6_an_unparseable_fire_time_falls_back_to_the_raw_string() {
    assert_eq!(poll::notification_body("not a time", &now()), "Due not a time");
}
