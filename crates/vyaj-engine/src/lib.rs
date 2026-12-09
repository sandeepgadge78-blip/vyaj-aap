pub mod hash;
pub mod ledger;
pub mod math;
pub mod search;

use core::slice;
use std::sync::Mutex;

static LAST_OUTPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

fn set_last_output(bytes: Vec<u8>) -> usize {
    let len = bytes.len();
    if let Ok(mut guard) = LAST_OUTPUT.lock() {
        *guard = bytes;
    }
    len
}

#[no_mangle]
pub extern "C" fn wasm_abi_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    core::mem::forget(buf);
    ptr
}

/// # Safety
/// Must only be called with a pointer and capacity allocated via `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[no_mangle]
pub extern "C" fn wasm_last_len() -> usize {
    LAST_OUTPUT.lock().map(|g| g.len()).unwrap_or(0)
}

#[no_mangle]
pub extern "C" fn wasm_last_ptr() -> *const u8 {
    LAST_OUTPUT.lock().map(|g| g.as_ptr()).unwrap_or(core::ptr::null())
}

/// Computes single-entry interest in paise (i64 return, saturating on overflow).
/// rate_scaled = rate * 10_000, rate_period: 0=monthly, 1=daily, 2=yearly
#[no_mangle]
pub extern "C" fn wasm_calc_interest(
    principal_paise: i64,
    rate_scaled: i64,
    rate_period: u8,
    days: i32,
    months: i32,
) -> i64 {
    let res = math::calc_interest_paise(
        principal_paise as i128,
        rate_scaled as i128,
        rate_period,
        days,
        months,
    );
    res.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

/// Computes SHA-256 hex digest of UTF-8 input bytes; output written to LAST_OUTPUT (64 bytes).
/// # Safety
/// `ptr` must point to `len` valid bytes.
#[no_mangle]
pub unsafe extern "C" fn wasm_sha256_hex(ptr: *const u8, len: usize) -> usize {
    let bytes = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(ptr, len)
    };
    let hex = hash::sha256_hex(bytes);
    set_last_output(hex.into_bytes())
}

/// Computes FNV-1a 32-bit checksum.
/// # Safety
/// `ptr` must point to `len` valid bytes.
#[no_mangle]
pub unsafe extern "C" fn wasm_fnv1a(ptr: *const u8, len: usize) -> u32 {
    let bytes = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(ptr, len)
    };
    hash::fnv1a_32(bytes)
}

#[no_mangle]
pub unsafe extern "C" fn wasm_normalize_search(ptr: *const u8, len: usize) -> usize {
    let bytes = if ptr.is_null() || len == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(ptr, len)
    };
    let text = core::str::from_utf8(bytes).unwrap_or("");
    set_last_output(search::normalize_search_text(text).into_bytes())
}

/// Evaluates packed borrower ledger batch. Output written to LAST_OUTPUT. Returns byte length (0 on error).
/// # Safety
/// `ptr` must point to `len` valid bytes.
#[no_mangle]
pub unsafe extern "C" fn wasm_compute_ledger_batch(ptr: *const u8, len: usize) -> usize {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let bytes = slice::from_raw_parts(ptr, len);
    match ledger::compute_ledger_batch(bytes) {
        Some(out) => set_last_output(out),
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_up_rounding_matches_js_bigint() {
        // ₹1,050 @ 1.13% monthly = 105000 * 11300 / 1000000 = 1186.5 -> 1187 paise
        assert_eq!(
            math::calc_interest_paise(105_000, 11_300, 0, 1, 1),
            1187
        );
        // Yearly Actual/365: ₹1,00,000 @ 12% for 73 days = ₹2,400 = 240000 paise
        assert_eq!(
            math::calc_interest_paise(10_000_000, 120_000, 2, 73, 1),
            240_000
        );
        // Daily: ₹50,000 @ 0.1% for 10 days = ₹500 = 50000 paise
        assert_eq!(
            math::calc_interest_paise(5_000_000, 1_000, 1, 10, 1),
            50_000
        );
    }

    #[test]
    fn scaled_decimal_handles_scientific_notation() {
        assert_eq!(math::scaled_decimal("0.1", 2), Some(10));
        assert_eq!(math::scaled_decimal("0.2", 2), Some(20));
        assert_eq!(math::scaled_decimal("1.235e2", 2), Some(12350));
        assert_eq!(math::scaled_decimal("5e-3", 2), Some(1)); // 0.005 * 100 = 0.5 -> 1 half-up
    }

    #[test]
    fn emi_conserves_principal_to_zero() {
        let res = math::calculate_emi(10_000_000, 20_000, 12, false).unwrap();
        assert_eq!(res.schedule.last().unwrap().balance_paise, 0);
        let flat = math::calculate_emi(10_000_000, 20_000, 12, true).unwrap();
        assert_eq!(flat.schedule.last().unwrap().balance_paise, 0);
    }

    #[test]
    fn sha256_known_vector() {
        assert_eq!(
            hash::sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn batch_ledger_computes_accurate_status_and_past_due() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&1u32.to_le_bytes()); // count = 1
        buf.push(0); // flags = active
        buf.push(0); // monthly
        buf.push(0); // reducing
        let ym_jan = 2026u32 * 12 + 0;
        let ym_mar = 2026u32 * 12 + 2;
        buf.extend_from_slice(&ym_jan.to_le_bytes()); // start_ym = 2026-01
        buf.extend_from_slice(&0u32.to_le_bytes()); // closed_ym
        buf.extend_from_slice(&ym_mar.to_le_bytes()); // target_ym = 2026-03
        buf.extend_from_slice(&20260315u32.to_le_bytes()); // as_of = 2026-03-15
        buf.push(5); // due_day = 5
        buf.extend_from_slice(&5_000_000i64.to_le_bytes()); // opening ₹50,000
        buf.extend_from_slice(&5_000_000i64.to_le_bytes()); // principal ₹50,000
        buf.extend_from_slice(&5_000_000i64.to_le_bytes()); // flat_principal
        buf.extend_from_slice(&20_000i64.to_le_bytes()); // 2% monthly
        buf.extend_from_slice(&0i64.to_le_bytes()); // fixed_interest
        buf.extend_from_slice(&5_000i64.to_le_bytes()); // late_fee = ₹50/day
        buf.extend_from_slice(&0i64.to_le_bytes()); // wallet
        buf.push(0); // paid_this_month = false
        buf.extend_from_slice(&40_000i64.to_le_bytes()); // partial = ₹400
        buf.extend_from_slice(&40_000i64.to_le_bytes()); // direct_cur_paid
        buf.extend_from_slice(&0i64.to_le_bytes()); // past_paid
        buf.extend_from_slice(&0i64.to_le_bytes()); // extra_out
        buf.extend_from_slice(&0i64.to_le_bytes()); // cash_pool
        buf.extend_from_slice(&0i64.to_le_bytes()); // custom_past_dues
        buf.extend_from_slice(&0u16.to_le_bytes()); // terms_len
        buf.extend_from_slice(&0u16.to_le_bytes()); // locks_len
        buf.extend_from_slice(&1u16.to_le_bytes()); // hist_len = 1 (Jan paid, Feb unpaid)
        buf.extend_from_slice(&ym_jan.to_le_bytes());
        buf.push(1);
        buf.extend_from_slice(&0i64.to_le_bytes());

        let out = ledger::compute_ledger_batch(&buf).unwrap();
        assert_eq!(out.len(), 72);
        assert_eq!(out[0], 2); // status = partial
        let late_days = u16::from_le_bytes([out[2], out[3]]);
        assert_eq!(late_days, 10); // 15 - 5 = 10 days
        let monthly_int = i64::from_le_bytes(out[16..24].try_into().unwrap());
        let rem_this_month = i64::from_le_bytes(out[40..48].try_into().unwrap());
        let past_due = i64::from_le_bytes(out[48..56].try_into().unwrap());
        let late_fee = i64::from_le_bytes(out[56..64].try_into().unwrap());
        let total_payable = i64::from_le_bytes(out[64..72].try_into().unwrap());
        assert_eq!(monthly_int, 100_000); // ₹1,000
        assert_eq!(rem_this_month, 60_000); // ₹600
        assert_eq!(past_due, 100_000); // Feb ₹1,000
        assert_eq!(late_fee, 50_000); // 10 * ₹50 = ₹500
        assert_eq!(total_payable, 210_000); // ₹2,100
    }
}
