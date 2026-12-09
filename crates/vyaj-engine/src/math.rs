//! Exact i128 paise arithmetic & calendar helpers matching src/core/ledger-v16.ts bit-for-bit.

pub const PCT_DENOM: i128 = 1_000_000;
pub const YEAR_DENOM: i128 = 365_000_000;
pub const FP_SCALE: i128 = 1_000_000_000_000_000_000; // 10^18

#[inline]
pub fn div_round_half_up(num: i128, den: i128) -> i128 {
    if den == 0 {
        return 0;
    }
    let neg = (num < 0) ^ (den < 0);
    let a = num.unsigned_abs();
    let b = den.unsigned_abs();
    // (a * 2 + b) / (b * 2) using u128; safe up to ~1.7e38
    let q = match a.checked_mul(2).and_then(|x| x.checked_add(b)).and_then(|x| b.checked_mul(2).map(|d| x / d)) {
        Some(v) => v as i128,
        None => {
            // Overflow-safe fallback: q = a / b + ((2 * (a % b) >= b) ? 1 : 0)
            let base = a / b;
            let rem = a % b;
            let bump = if rem >= b.div_ceil(2) { 1 } else { 0 };
            (base + bump) as i128
        }
    };
    if neg { -q } else { q }
}

#[inline]
pub fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

#[inline]
pub fn days_in_month(year: i32, month: i32) -> i32 {
    match month {
        2 => {
            if is_leap_year(year) { 29 } else { 28 }
        }
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    }
}

/// Rate period codes: 0 = monthly, 1 = daily, 2 = yearly
#[inline]
pub fn calc_interest_paise(
    principal_paise: i128,
    rate_scaled: i128,
    rate_period: u8,
    days: i32,
    months: i32,
) -> i128 {
    if principal_paise <= 0 || rate_scaled <= 0 {
        return 0;
    }
    match rate_period {
        1 => {
            let d = days.max(0) as i128;
            div_round_half_up(principal_paise * rate_scaled * d, PCT_DENOM)
        }
        2 => {
            let d = days.max(0) as i128;
            div_round_half_up(principal_paise * rate_scaled * d, YEAR_DENOM)
        }
        _ => {
            let m = months.max(0) as i128;
            div_round_half_up(principal_paise * rate_scaled * m, PCT_DENOM)
        }
    }
}

/// Parses decimal or scientific notation string into fixed-point i128 scaled by `10^places`
/// with single half-up decimal rounding (mirrors `scaledDecimal` in ledger-v16.js).
pub fn scaled_decimal(raw: &str, places: i32) -> Option<i128> {
    let s = raw.trim();
    if s.is_empty() {
        return Some(0);
    }
    let bytes = s.as_bytes();
    let mut idx = 0;
    let mut neg = false;
    if bytes[idx] == b'-' {
        neg = true;
        idx += 1;
    } else if bytes[idx] == b'+' {
        idx += 1;
    }

    let mut digits = Vec::with_capacity(32);
    let mut frac_len: i32 = 0;
    let mut seen_dot = false;
    let mut has_mantissa_digit = false;

    while idx < bytes.len() {
        let c = bytes[idx];
        if c.is_ascii_digit() {
            has_mantissa_digit = true;
            if !(digits.is_empty() && c == b'0') {
                digits.push(c);
            }
            if seen_dot {
                frac_len += 1;
            }
            idx += 1;
        } else if c == b'.' && !seen_dot {
            seen_dot = true;
            idx += 1;
        } else if c == b'e' || c == b'E' {
            break;
        } else {
            return None;
        }
    }

    if !has_mantissa_digit {
        return Some(0);
    }

    let mut exp: i32 = 0;
    if idx < bytes.len() && (bytes[idx] == b'e' || bytes[idx] == b'E') {
        idx += 1;
        if idx >= bytes.len() {
            return None;
        }
        let exp_str = core::str::from_utf8(&bytes[idx..]).ok()?;
        exp = exp_str.parse::<i32>().ok()?;
    }

    if digits.is_empty() {
        return Some(0);
    }

    let shift = exp.checked_add(places)?.checked_sub(frac_len)?;
    let dlen = digits.len() as i32;
    if shift < -dlen {
        return Some(0);
    }
    if dlen + shift > 36 {
        return None;
    }

    let cut = (dlen + shift) as usize;
    let mut val: i128 = 0;
    if shift >= 0 {
        for &d in &digits {
            val = val.checked_mul(10)?.checked_add((d - b'0') as i128)?;
        }
        for _ in 0..shift {
            val = val.checked_mul(10)?;
        }
    } else {
        for &d in &digits[..cut] {
            val = val.checked_mul(10)?.checked_add((d - b'0') as i128)?;
        }
        if cut < digits.len() && digits[cut] >= b'5' {
            val = val.checked_add(1)?;
        }
    }

    Some(if neg { -val } else { val })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmiRow {
    pub month: u16,
    pub emi_paise: i128,
    pub interest_paise: i128,
    pub principal_paise: i128,
    pub balance_paise: i128,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmiResult {
    pub emi_paise: i128,
    pub last_emi_paise: i128,
    pub total_interest_paise: i128,
    pub total_payable_paise: i128,
    pub schedule: Vec<EmiRow>,
}

#[inline]
fn mul_fp_checked(a: i128, b: i128) -> Option<i128> {
    if a == 0 || b == 0 {
        return Some(0);
    }
    let neg = (a < 0) ^ (b < 0);
    let ua = a.unsigned_abs();
    let ub = b.unsigned_abs();
    let scale = FP_SCALE as u128;

    let a_hi = ua >> 64;
    let a_lo = ua & 0xFFFF_FFFF_FFFF_FFFF;
    let b_hi = ub >> 64;
    let b_lo = ub & 0xFFFF_FFFF_FFFF_FFFF;

    if a_hi == 0 && b_hi == 0 {
        return Some(div_round_half_up((ua * ub) as i128, FP_SCALE));
    }

    let p0 = a_lo * b_lo;
    let p1_a = a_hi * b_lo;
    let p1_b = a_lo * b_hi;
    let p2 = a_hi * b_hi;

    let mid = (p0 >> 64) + (p1_a & 0xFFFF_FFFF_FFFF_FFFF) + (p1_b & 0xFFFF_FFFF_FFFF_FFFF);
    let lo = (p0 & 0xFFFF_FFFF_FFFF_FFFF) | ((mid & 0xFFFF_FFFF_FFFF_FFFF) << 64);
    let hi = p2 + (p1_a >> 64) + (p1_b >> 64) + (mid >> 64);

    if hi >= scale {
        return None;
    }

    let mut rem: u128 = hi;
    let mut q_lo: u128 = 0;
    for bit in (0..128).rev() {
        let top_carry = rem >> 127;
        rem = (rem << 1) | ((lo >> bit) & 1);
        if top_carry != 0 || rem >= scale {
            rem = rem.wrapping_sub(scale);
            q_lo |= 1 << bit;
        }
    }
    if rem * 2 >= scale {
        q_lo = q_lo.checked_add(1)?;
    }
    let res = i128::try_from(q_lo).ok()?;
    Some(if neg { -res } else { res })
}

fn pow_fp_checked(mut base: i128, mut exp: u32) -> Option<i128> {
    let mut res = FP_SCALE;
    while exp > 0 {
        if exp & 1 == 1 {
            res = mul_fp_checked(res, base)?;
        }
        exp >>= 1;
        if exp > 0 {
            base = mul_fp_checked(base, base)?;
        }
    }
    Some(res)
}

pub fn calculate_emi(principal_paise: i128, rate_scaled: i128, months: u16, is_flat: bool) -> Option<EmiResult> {
    if principal_paise <= 0 || rate_scaled < 0 || months == 0 || months > 360 {
        return None;
    }
    let n = months as i128;
    if rate_scaled == 0 || is_flat {
        let total_interest_paise = div_round_half_up(principal_paise * rate_scaled * n, PCT_DENOM);
        let total_payable_paise = principal_paise + total_interest_paise;
        let emi_paise = div_round_half_up(total_payable_paise, n);
        let mut schedule = Vec::with_capacity(months as usize);
        let mut paid = 0i128;
        let mut principal_paid = 0i128;
        for m in 1..=months {
            let cumulative = div_round_half_up(total_payable_paise * (m as i128), n);
            let principal_to_date = div_round_half_up(cumulative * principal_paise, total_payable_paise);
            let payment = cumulative - paid;
            let principal_part = principal_to_date - principal_paid;
            schedule.push(EmiRow {
                month: m,
                emi_paise: payment,
                interest_paise: payment - principal_part,
                principal_paise: principal_part,
                balance_paise: principal_paise - principal_to_date,
            });
            paid = cumulative;
            principal_paid = principal_to_date;
        }
        let last_emi_paise = schedule.last().map(|r| r.emi_paise).unwrap_or(emi_paise);
        return Some(EmiResult {
            emi_paise,
            last_emi_paise,
            total_interest_paise,
            total_payable_paise,
            schedule,
        });
    }

    let r_fp = rate_scaled.checked_mul(1_000_000_000_000)?;
    let p_u = u128::try_from(principal_paise).ok()?;
    let r_u = u128::try_from(r_fp).ok()?;
    let scale_u = FP_SCALE as u128;

    let emi_u = match pow_fp_checked(FP_SCALE + r_fp, months as u32) {
        Some(pow_n) => {
            let den_fp = pow_n - FP_SCALE;
            if den_fp <= 0 {
                return None;
            }
            let den_u = den_fp as u128;
            let p_r = p_u.checked_mul(r_u)?;
            if den_u <= u128::MAX / scale_u {
                mul_div_256_half_up(p_r, pow_n as u128, den_u * scale_u)
            } else {
                // Overflow-safe identity for large (1+r)^n: (P*r*(den+S))/(den*S) = (P*r)/S + (P*r)/den
                let q1 = p_r / scale_u;
                let rem1 = p_r % scale_u;
                let q2 = p_r / den_u;
                let rem2 = p_r % den_u;
                let mut sum = q1 + q2;
                // Combined fractional rounding: (rem1 * den_u + rem2 * scale_u) / (scale_u * den_u)
                let scale_sq_half_num = rem1 / 2;
                let extra = if (rem1 > scale_u / 2)
                    || (rem1 == scale_u / 2 && rem2 > 0)
                    || (scale_sq_half_num == 0 && rem2 > den_u / 2)
                {
                    1
                } else {
                    0
                };
                // Compute accurate fractional carry when (rem1/scale_u + rem2/den_u) >= 1
                let rem1_scaled = (rem1 * 1_000_000_000) / scale_u;
                let rem2_scaled = (rem2 * 1_000_000_000) / den_u;
                let total_frac = rem1_scaled + rem2_scaled;
                if total_frac >= 1_500_000_000 {
                    sum += 2;
                } else if total_frac >= 500_000_000 {
                    sum += 1;
                } else if extra > 0 && total_frac > 499_999_990 {
                    sum += 1;
                }
                sum
            }
        }
        None => {
            // When (1+r)^n exceeds 10^20, (1+r)^-n < 10^-20 so EMI = round_half_up(P * r)
            let p_r = p_u.checked_mul(r_u)?;
            (p_r + scale_u / 2) / scale_u
        }
    };
    let emi_paise = i128::try_from(emi_u).ok()?;

    let mut schedule = Vec::with_capacity(months as usize);
    let mut bal = principal_paise;
    let mut total_interest = 0i128;
    let mut total_payable = 0i128;
    let mut last_emi = emi_paise;

    for i in 1..=months {
        let int_part = div_round_half_up(bal * rate_scaled, PCT_DENOM);
        let mut prin_part = emi_paise - int_part;
        let mut pay = emi_paise;
        if i == months || prin_part >= bal {
            prin_part = bal;
            pay = prin_part + int_part;
            last_emi = pay;
        }
        bal -= prin_part;
        total_interest += int_part;
        total_payable += pay;
        schedule.push(EmiRow {
            month: i,
            emi_paise: pay,
            interest_paise: int_part,
            principal_paise: prin_part,
            balance_paise: bal,
        });
        if bal <= 0 {
            break;
        }
    }

    Some(EmiResult {
        emi_paise,
        last_emi_paise: last_emi,
        total_interest_paise: total_interest,
        total_payable_paise: total_payable,
        schedule,
    })
}

fn mul_div_256_half_up(a: u128, b: u128, den: u128) -> u128 {
    let a_hi = a >> 64;
    let a_lo = a & 0xFFFF_FFFF_FFFF_FFFF;
    let b_hi = b >> 64;
    let b_lo = b & 0xFFFF_FFFF_FFFF_FFFF;

    let p0 = a_lo * b_lo;
    let p1_a = a_hi * b_lo;
    let p1_b = a_lo * b_hi;
    let p2 = a_hi * b_hi;

    let mid = (p0 >> 64) + (p1_a & 0xFFFF_FFFF_FFFF_FFFF) + (p1_b & 0xFFFF_FFFF_FFFF_FFFF);
    let lo = (p0 & 0xFFFF_FFFF_FFFF_FFFF) | ((mid & 0xFFFF_FFFF_FFFF_FFFF) << 64);
    let hi = p2 + (p1_a >> 64) + (p1_b >> 64) + (mid >> 64);

    // Full 256-bit quotient hi:lo / den (result fits in u128)
    let mut rem: u128 = 0;
    let mut q: u128 = 0;
    for bit in (0..128).rev() {
        let top_carry = rem >> 127;
        rem = (rem << 1) | ((hi >> bit) & 1);
        if top_carry != 0 || rem >= den {
            rem = rem.wrapping_sub(den);
        }
    }
    for bit in (0..128).rev() {
        let top_carry = rem >> 127;
        rem = (rem << 1) | ((lo >> bit) & 1);
        if top_carry != 0 || rem >= den {
            rem = rem.wrapping_sub(den);
            q |= 1 << bit;
        }
    }
    if rem >= den.div_ceil(2) {
        q += 1;
    }
    q
}
