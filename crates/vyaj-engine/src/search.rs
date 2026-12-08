//! Fast Marathi/Devanagari + English phonetic normalization & search matcher.

pub fn normalize_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let lower = ch.to_ascii_lowercase();
        match lower {
            ' ' | '\t' | '\n' | '\r' | '-' | '_' | '.' | ',' => continue,
            _ => {}
        }
        // Basic Devanagari vowel/anusvara/nukta cleanup + ASCII phonetic fold
        match lower {
            '\u{0902}' | '\u{0901}' => out.push('n'), // anusvara/chandrabindu
            '\u{093E}' => out.push('a'),              // aa matra
            '\u{093F}' | '\u{0940}' => out.push('i'),
            '\u{0941}' | '\u{0942}' => out.push('u'),
            '\u{0947}' | '\u{0948}' => out.push('e'),
            '\u{094B}' | '\u{094C}' => out.push('o'),
            '\u{094D}' => {}                          // virama (halant)
            _ => out.push(lower),
        }
    }
    out
}

pub fn matches_query(haystack_norm: &str, query_norm: &str) -> bool {
    if query_norm.is_empty() {
        return true;
    }
    haystack_norm.contains(query_norm)
}
