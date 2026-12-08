//! Compact binary batch ledger evaluator for Vyaj Hishob Vahi.
//!
//! Binary Record Input Layout (Little-Endian) for each borrower:
//! - flags: u8 (bit 0 = is_closed, bit 1 = has_as_of_date)
//! - rate_period: u8 (0 = monthly, 1 = daily, 2 = yearly)
//! - interest_type: u8 (0 = reducing, 1 = flat)
//! - start_ym_packed: u32 (year * 12 + (month - 1))
//! - closed_ym_packed: u32 (0 if none)
//! - target_ym_packed: u32
//! - as_of_yyyymmdd: u32 (0 if none)
//! - due_day: u8
//! - opening_principal_paise: i64
//! - principal_paise: i64
//! - flat_principal_paise: i64
//! - rate_scaled: i64 (rate * 10_000)
//! - fixed_interest_paise: i64
//! - late_fee_per_day_paise: i64
//! - wallet_balance_paise: i64
//! - paid_this_month_flag: u8 (0 = none, 1 = full paid)
//! - partial_this_month_paise: i64
//! - direct_cur_paid_paise: i64
//! - past_paid_in_month_paise: i64
//! - extra_out_non_custom_paise: i64
//! - custom_cash_pool_paise: i64
//! - custom_past_dues_total_paise: i64
//! - terms_count: u16 -> [effective_ym_packed: u32, principal_paise: i64, flat_principal_paise: i64, rate_scaled: i64, rate_period: u8, interest_type: u8, fixed_interest_paise: i64]
//! - locks_count: u16 -> [ym_packed: u32, interest_paise: i64]
//! - hist_months_count: u16 -> [ym_packed: u32, paid_full: u8, partial_paise: i64]
//!
//! Output per borrower (64 bytes LE):
//! - status: u8 (0=pending, 1=paid, 2=partial, 3=closed)
//! - is_locked: u8
//! - late_days: u16
//! - _pad: u32
//! - effective_principal_paise: i64
//! - monthly_interest_paise: i64
//! - paid_this_month_paise: i64
//! - collected_in_month_paise: i64
//! - remaining_this_month_paise: i64
//! - past_due_paise: i64
//! - late_fee_paise: i64
//! - total_payable_paise: i64

use crate::math::{calc_interest_paise, days_in_month, is_leap_year};

struct Cursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    #[inline]
    fn u8(&mut self) -> Option<u8> {
        let v = *self.buf.get(self.pos)?;
        self.pos += 1;
        Some(v)
    }

    #[inline]
    fn u16(&mut self) -> Option<u16> {
        let s = self.buf.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(u16::from_le_bytes([s[0], s[1]]))
    }

    #[inline]
    fn u32(&mut self) -> Option<u32> {
        let s = self.buf.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    #[inline]
    fn i64(&mut self) -> Option<i64> {
        let s = self.buf.get(self.pos..self.pos + 8)?;
        self.pos += 8;
        Some(i64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
    }
}

#[inline]
fn unpack_ym(packed: u32) -> (i32, i32) {
    let year = (packed / 12) as i32;
    let month = ((packed % 12) + 1) as i32;
    (year, month)
}

fn days_between_ymd(y1: i32, m1: i32, d1: i32, y2: i32, m2: i32, d2: i32) -> i32 {
    fn days_from_civil(y: i32, m: i32, d: i32) -> i32 {
        let y = y - if m <= 2 { 1 } else { 0 };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = y - era * 400;
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146097 + doe
    }
    let _ = is_leap_year(y1);
    (days_from_civil(y2, m2, d2) - days_from_civil(y1, m1, d1)).max(0)
}

struct TermSlice {
    effective_ym: u32,
    principal: i64,
    flat_principal: i64,
    rate_scaled: i64,
    rate_period: u8,
    interest_type: u8,
    fixed_interest: i64,
}

pub fn compute_ledger_batch(input: &[u8]) -> Option<Vec<u8>> {
    let mut cur = Cursor::new(input);
    let count = cur.u32()? as usize;
    let mut out = Vec::with_capacity(count * 72);

    for _ in 0..count {
        let flags = cur.u8()?;
        let is_closed_flag = (flags & 1) != 0;
        let base_rate_period = cur.u8()?;
        let base_interest_type = cur.u8()?;
        let start_ym = cur.u32()?;
        let closed_ym = cur.u32()?;
        let target_ym = cur.u32()?;
        let as_of_ymd = cur.u32()?;
        let due_day = cur.u8()? as i32;
        let opening_principal = cur.i64()?;
        let base_principal = cur.i64()?;
        let _base_flat_principal = cur.i64()?;
        let base_rate_scaled = cur.i64()?;
        let base_fixed_interest = cur.i64()?;
        let late_fee_per_day = cur.i64()?;
        let _wallet_balance = cur.i64()?;
        let paid_this_month_flag = cur.u8()? != 0;
        let partial_this_month = cur.i64()?;
        let direct_cur_paid = cur.i64()?;
        let past_paid_in_month = cur.i64()?;
        let extra_out_non_custom = cur.i64()?;
        let mut remaining_cash_pool = cur.i64()? as i128;
        let custom_past_dues_after_pool = cur.i64()? as i128;

        let terms_len = cur.u16()? as usize;
        let mut terms = Vec::with_capacity(terms_len);
        for _ in 0..terms_len {
            terms.push(TermSlice {
                effective_ym: cur.u32()?,
                principal: cur.i64()?,
                flat_principal: cur.i64()?,
                rate_scaled: cur.i64()?,
                rate_period: cur.u8()?,
                interest_type: cur.u8()?,
                fixed_interest: cur.i64()?,
            });
        }
        terms.sort_by_key(|t| t.effective_ym);

        let locks_len = cur.u16()? as usize;
        let mut locks = Vec::with_capacity(locks_len);
        for _ in 0..locks_len {
            locks.push((cur.u32()?, cur.i64()?));
        }

        let hist_len = cur.u16()? as usize;
        let mut hist = Vec::with_capacity(hist_len);
        for _ in 0..hist_len {
            hist.push((cur.u32()?, cur.u8()? != 0, cur.i64()?));
        }

        let resolve_month_int = |ym_p: u32| -> (i64, i64, bool) {
            let (y, m) = unpack_ym(ym_p);
            let mdays = days_in_month(y, m);
            let mut matched: Option<&TermSlice> = None;
            for t in &terms {
                if t.effective_ym <= ym_p {
                    matched = Some(t);
                } else {
                    break;
                }
            }
            let (eff_p, rate_s, r_per, fixed_p) = match matched {
                Some(t) => {
                    let bp = if t.interest_type == 1 { t.flat_principal } else { t.principal };
                    (bp, t.rate_scaled, t.rate_period, t.fixed_interest)
                }
                None => {
                    let bp = if !terms.is_empty() {
                        opening_principal
                    } else if base_interest_type == 1 {
                        opening_principal
                    } else {
                        base_principal
                    };
                    (bp, base_rate_scaled, base_rate_period, base_fixed_interest)
                }
            };
            if let Some((_, lp)) = locks.iter().find(|(k, _)| *k == ym_p) {
                return (*lp, eff_p, true);
            }
            let int_p = if fixed_p > 0 {
                fixed_p as i128
            } else {
                calc_interest_paise(eff_p as i128, rate_s as i128, r_per, mdays, 1)
            };
            (int_p as i64, eff_p, false)
        };

        let (cur_int, eff_prin, is_locked) = resolve_month_int(target_ym);
        let paid_cur = if paid_this_month_flag {
            cur_int
        } else {
            partial_this_month.min(cur_int).max(0)
        };
        let collected_in_month = direct_cur_paid + past_paid_in_month + extra_out_non_custom;

        if is_closed_flag && (closed_ym == 0 || closed_ym <= target_ym) {
            let c_paid = if closed_ym == target_ym { paid_cur } else { 0 };
            let c_col = if closed_ym == target_ym { collected_in_month } else { 0 };
            out.push(3); // status = closed
            out.push(0);
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&0i64.to_le_bytes()); // effective_principal
            out.extend_from_slice(&0i64.to_le_bytes()); // monthly_interest
            out.extend_from_slice(&c_paid.to_le_bytes());
            out.extend_from_slice(&c_col.to_le_bytes());
            out.extend_from_slice(&0i64.to_le_bytes()); // remaining_this_month
            out.extend_from_slice(&0i64.to_le_bytes()); // past_due
            out.extend_from_slice(&0i64.to_le_bytes()); // late_fee
            out.extend_from_slice(&0i64.to_le_bytes()); // total_payable
            continue;
        }

        let mut past_due: i128 = custom_past_dues_after_pool;
        let mut cursor_ym = if start_ym > 0 { start_ym } else { target_ym };
        let mut guard = 0;
        while cursor_ym < target_ym && guard < 240 {
            guard += 1;
            let (c_int, _, _) = resolve_month_int(cursor_ym);
            let c_int128 = c_int as i128;
            let mut c_paid128 = 0i128;
            if let Some((_, p_full, p_part)) = hist.iter().find(|(ym, _, _)| *ym == cursor_ym) {
                c_paid128 = if *p_full {
                    c_int128
                } else {
                    (*p_part as i128).min(c_int128).max(0)
                };
            }
            let mut c_rem = if c_int128 > c_paid128 { c_int128 - c_paid128 } else { 0 };
            if c_rem > 0 && remaining_cash_pool > 0 {
                let cut = c_rem.min(remaining_cash_pool);
                c_rem -= cut;
                remaining_cash_pool -= cut;
            }
            past_due += c_rem;
            cursor_ym += 1;
        }

        let rem_this_month = (cur_int - paid_cur).max(0);
        let status: u8 = if rem_this_month == 0 && cur_int > 0 {
            1 // paid
        } else if paid_cur > 0 && rem_this_month > 0 {
            2 // partial
        } else {
            0 // pending
        };

        let settled_for_late = status == 1 || (cur_int == 0 && past_due == 0);
        let (late_days, late_fee) = if !settled_for_late && late_fee_per_day > 0 && (1..=31).contains(&due_day) && as_of_ymd > 0 {
            let (ty, tm) = unpack_ym(target_ym);
            let md = days_in_month(ty, tm);
            let d_due = due_day.min(md);
            let due_ymd = (ty as u32) * 10000 + (tm as u32) * 100 + (d_due as u32);
            if as_of_ymd > due_ymd {
                let ay = (as_of_ymd / 10000) as i32;
                let am = ((as_of_ymd / 100) % 100) as i32;
                let ad = (as_of_ymd % 100) as i32;
                let days = days_between_ymd(ty, tm, d_due, ay, am, ad);
                (days.min(u16::MAX as i32) as u16, (late_fee_per_day as i128) * (days as i128))
            } else {
                (0u16, 0i128)
            }
        } else {
            (0u16, 0i128)
        };

        let total_payable = past_due + (rem_this_month as i128) + late_fee;

        out.push(status);
        out.push(if is_locked { 1 } else { 0 });
        out.extend_from_slice(&late_days.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&eff_prin.to_le_bytes());
        out.extend_from_slice(&cur_int.to_le_bytes());
        out.extend_from_slice(&paid_cur.to_le_bytes());
        out.extend_from_slice(&collected_in_month.to_le_bytes());
        out.extend_from_slice(&rem_this_month.to_le_bytes());
        out.extend_from_slice(&(past_due as i64).to_le_bytes());
        out.extend_from_slice(&(late_fee as i64).to_le_bytes());
        out.extend_from_slice(&(total_payable as i64).to_le_bytes());
    }

    Some(out)
}
