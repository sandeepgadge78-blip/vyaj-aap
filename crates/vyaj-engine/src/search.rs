//! Fast Marathi/Devanagari + English phonetic normalization & search matcher.
//! Mirrors `marathiToRomanSkeleton` in `src-ts/ui/dom-utils.ts` symmetrically.

pub fn normalize_search_text(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let replaced = lower
        .replace("gyan", "dnyan")
        .replace("क्ष", "ksh")
        .replace("ज्ञ", "dny")
        .replace("त्र", "tr")
        .replace("श्र", "shr");

    let mut roman = String::with_capacity(replaced.len() * 2);
    for ch in replaced.chars() {
        match ch {
            'अ' | 'आ' | 'ा' => roman.push('a'),
            'इ' | 'ई' | 'ि' | 'ी' => roman.push('i'),
            'उ' | 'ऊ' | 'ु' | 'ू' => roman.push('u'),
            'ऋ' | 'ृ' => roman.push_str("ri"),
            'ए' | 'ॅ' | 'े' => roman.push('e'),
            'ऐ' | 'ै' => roman.push_str("ai"),
            'ओ' | 'ॉ' | 'ो' => roman.push('o'),
            'औ' | 'ौ' => roman.push_str("au"),
            'ं' | 'ँ' | 'ङ' | 'ञ' => roman.push('n'),
            'ः' => roman.push('h'),
            'क' => roman.push('k'),
            'ख' => roman.push_str("kh"),
            'ग' => roman.push('g'),
            'घ' => roman.push_str("gh"),
            'च' => roman.push_str("ch"),
            'छ' => roman.push_str("chh"),
            'ज' => roman.push('j'),
            'झ' => roman.push_str("jh"),
            'ट' | 'त' => roman.push('t'),
            'ठ' | 'थ' => roman.push_str("th"),
            'ड' | 'द' => roman.push('d'),
            'ढ' | 'ध' => roman.push_str("dh"),
            'ण' | 'न' => roman.push('n'),
            'प' => roman.push('p'),
            'फ' => roman.push_str("ph"),
            'ब' => roman.push('b'),
            'भ' => roman.push_str("bh"),
            'म' => roman.push('m'),
            'य' => roman.push('y'),
            'र' => roman.push('r'),
            'ल' | 'ळ' => roman.push('l'),
            'व' => roman.push('v'),
            'श' | 'ष' => roman.push_str("sh"),
            'स' => roman.push('s'),
            'ह' => roman.push('h'),
            '्' | '़' => {}
            '०' => roman.push('0'),
            '१' => roman.push('1'),
            '२' => roman.push('2'),
            '३' => roman.push('3'),
            '४' => roman.push('4'),
            '५' => roman.push('5'),
            '६' => roman.push('6'),
            '७' => roman.push('7'),
            '८' => roman.push('8'),
            '९' => roman.push('9'),
            _ => roman.push(ch),
        }
    }

    let mut out = String::with_capacity(roman.len());
    for ch in roman.chars() {
        match ch {
            'f' => out.push_str("ph"),
            'w' => out.push('v'),
            'a' | 'e' | 'i' | 'o' | 'u' | ' ' | '\t' | '\n' | '\r' | '-' | '_' | '.' | ',' => {}
            _ => out.push(ch),
        }
    }
    out
}

pub fn matches_query(haystack: &str, query: &str) -> bool {
    let q = query.trim();
    if q.is_empty() {
        return true;
    }
    if haystack.to_ascii_lowercase().contains(&q.to_ascii_lowercase()) {
        return true;
    }
    let q_norm = normalize_search_text(q);
    if q_norm.is_empty() {
        return false;
    }
    normalize_search_text(haystack).contains(&q_norm)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_english_and_marathi_symmetrically() {
        assert_eq!(normalize_search_text("पाटील"), normalize_search_text("patil"));
        assert!(matches_query("राजेश पाटील", "patil"));
        assert!(matches_query("Rajesh Patil", "पाटील"));
        assert!(matches_query("Fatima Wagh", "phatima"));
    }
}
