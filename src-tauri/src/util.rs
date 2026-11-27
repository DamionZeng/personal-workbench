use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, Timelike};

pub fn now() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

pub fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn parse_date(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

pub fn parse_dt(date: &str, time: Option<&str>) -> Option<NaiveDateTime> {
    let d = parse_date(date)?;
    let t = time.and_then(|t| chrono::NaiveTime::parse_from_str(t, "%H:%M").ok())
        .unwrap_or_else(|| chrono::NaiveTime::from_hms_opt(9, 0, 0).unwrap());
    Some(d.and_time(t))
}

/// 距离今天零点的天数差（今天 = 0，过期 = 负数）
pub fn days_left(date: &str) -> Option<i64> {
    let d = parse_date(date)?;
    let today = Local::now().date_naive();
    Some((d - today).num_days())
}

pub fn date_add_days(date: &str, days: i64) -> Option<String> {
    let d = parse_date(date)?;
    Some((d + Duration::days(days)).format("%Y-%m-%d").to_string())
}

pub fn last_day_of_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    let first_next = NaiveDate::from_ymd_opt(ny, nm, 1).unwrap();
    first_next.pred_opt().unwrap().day()
}

/// 计算下一次重复日期
pub fn next_repeat(date: &str, rule: &str) -> Option<String> {
    let d = parse_date(date)?;
    match rule {
        "daily" => Some((d + Duration::days(1)).format("%Y-%m-%d").to_string()),
        "weekdays" => {
            let mut cur = d + Duration::days(1);
            while cur.weekday().num_days_from_monday() >= 5 {
                cur = cur + Duration::days(1);
            }
            Some(cur.format("%Y-%m-%d").to_string())
        }
        "weekly" => Some((d + Duration::days(7)).format("%Y-%m-%d").to_string()),
        "monthly" => {
            let (y, m, day) = (d.year(), d.month(), d.day());
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            let day = day.min(last_day_of_month(ny, nm));
            NaiveDate::from_ymd_opt(ny, nm, day).map(|x| x.format("%Y-%m-%d").to_string())
        }
        "yearly" => {
            let (y, m, day) = (d.year() + 1, d.month(), d.day());
            let day = day.min(last_day_of_month(y, m));
            NaiveDate::from_ymd_opt(y, m, day).map(|x| x.format("%Y-%m-%d").to_string())
        }
        other => {
            if let Some(n) = other.strip_prefix("days:") {
                let n: i64 = n.parse().ok()?;
                if n <= 0 {
                    return None;
                }
                Some((d + Duration::days(n)).format("%Y-%m-%d").to_string())
            } else {
                None
            }
        }
    }
}

pub fn fmt_dt(dt: NaiveDateTime) -> String {
    dt.format("%Y-%m-%dT%H:%M:%S").to_string()
}

pub fn now_dt() -> NaiveDateTime {
    let n = Local::now().naive_local();
    n.with_second(0).unwrap_or(n).with_nanosecond(0).unwrap_or(n)
}

pub fn add_minutes(dt: NaiveDateTime, minutes: i64) -> NaiveDateTime {
    dt + Duration::minutes(minutes)
}

pub fn add_days(dt: NaiveDateTime, days: i64) -> NaiveDateTime {
    dt + Duration::days(days)
}

pub fn minutes_between(a: &str, b: &str) -> Option<i64> {
    let da = NaiveDateTime::parse_from_str(a, "%Y-%m-%dT%H:%M:%S").ok()?;
    let db = NaiveDateTime::parse_from_str(b, "%Y-%m-%dT%H:%M:%S").ok()?;
    Some((db - da).num_minutes())
}
