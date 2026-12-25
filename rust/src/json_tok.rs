//! Zero-dependency RFC 8259 JSON tokenizer, string escaper, and lightweight JSON value helpers.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonToken {
    Str(String),
    Number(String),
    Bool(bool),
    Null,
    Punct(char),
}

pub fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn unescape_json_string(raw_with_quotes: &str) -> Option<String> {
    let bytes = raw_with_quotes.as_bytes();
    if bytes.len() < 2 || bytes[0] != b'"' || bytes[bytes.len() - 1] != b'"' {
        return None;
    }
    let inner = &raw_with_quotes[1..raw_with_quotes.len() - 1];
    let mut chars = inner.chars().peekable();
    let mut out = String::with_capacity(inner.len());
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let esc = chars.next()?;
        match esc {
            '"' => out.push('"'),
            '\\' => out.push('\\'),
            '/' => out.push('/'),
            'b' => out.push('\u{0008}'),
            'f' => out.push('\u{000c}'),
            'n' => out.push('\n'),
            'r' => out.push('\r'),
            't' => out.push('\t'),
            'u' => {
                let code = read_hex4(&mut chars)?;
                if (0xD800..=0xDBFF).contains(&code) {
                    if chars.next() != Some('\\') || chars.next() != Some('u') {
                        return None;
                    }
                    let low = read_hex4(&mut chars)?;
                    if !(0xDC00..=0xDFFF).contains(&low) {
                        return None;
                    }
                    let combined = 0x10000 + (((code - 0xD800) << 10) | (low - 0xDC00));
                    out.push(char::from_u32(combined)?);
                } else {
                    out.push(char::from_u32(code)?);
                }
            }
            _ => return None,
        }
    }
    Some(out)
}

fn read_hex4<I: Iterator<Item = char>>(chars: &mut I) -> Option<u32> {
    let mut val = 0u32;
    for _ in 0..4 {
        let ch = chars.next()?;
        let d = ch.to_digit(16)?;
        val = (val << 4) | d;
    }
    Some(val)
}

pub fn tokenize_json(text: &str) -> Option<Vec<JsonToken>> {
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut i = 0;
    let mut tokens = Vec::new();
    while i < n {
        while i < n && matches!(bytes[i], b' ' | b'\t' | b'\r' | b'\n') {
            i += 1;
        }
        if i >= n {
            break;
        }
        match bytes[i] {
            b'{' | b'}' | b'[' | b']' | b':' | b',' => {
                tokens.push(JsonToken::Punct(bytes[i] as char));
                i += 1;
            }
            b'"' => {
                let start = i;
                i += 1;
                while i < n {
                    if bytes[i] == b'\\' {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                if i > n || bytes[i - 1] != b'"' {
                    return None;
                }
                tokens.push(JsonToken::Str(text[start..i].to_string()));
            }
            b'-' | b'0'..=b'9' => {
                let start = i;
                if bytes[i] == b'-' {
                    i += 1;
                }
                let digits_start = i;
                while i < n && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                if i == digits_start {
                    return None;
                }
                if i < n && bytes[i] == b'.' {
                    i += 1;
                    let frac_start = i;
                    while i < n && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    if i == frac_start {
                        return None;
                    }
                }
                if i < n && matches!(bytes[i], b'e' | b'E') {
                    i += 1;
                    if i < n && matches!(bytes[i], b'+' | b'-') {
                        i += 1;
                    }
                    let exp_start = i;
                    while i < n && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    if i == exp_start {
                        return None;
                    }
                }
                tokens.push(JsonToken::Number(text[start..i].to_string()));
            }
            _ => {
                if text[i..].starts_with("true") {
                    tokens.push(JsonToken::Bool(true));
                    i += 4;
                } else if text[i..].starts_with("false") {
                    tokens.push(JsonToken::Bool(false));
                    i += 5;
                } else if text[i..].starts_with("null") {
                    tokens.push(JsonToken::Null);
                    i += 4;
                } else {
                    return None;
                }
            }
        }
    }
    if tokens.is_empty() {
        None
    } else {
        Some(tokens)
    }
}

/// Extract all top-level keys of a JSON object in appearance order.
pub fn extract_json_object_keys(json_text: &str) -> Vec<String> {
    let Some(toks) = tokenize_json(json_text) else {
        return Vec::new();
    };
    let mut keys = Vec::new();
    let mut depth = 0i32;
    for i in 0..toks.len() {
        match &toks[i] {
            JsonToken::Punct('{') | JsonToken::Punct('[') => depth += 1,
            JsonToken::Punct('}') | JsonToken::Punct(']') => depth -= 1,
            JsonToken::Str(raw_k)
                if depth == 1 && matches!(toks.get(i + 1), Some(JsonToken::Punct(':'))) =>
            {
                if let Some(k) = unescape_json_string(raw_k) {
                    keys.push(k);
                }
            }
            _ => {}
        }
    }
    keys
}

/// Extract a top-level string field from a flat/nested JSON object string (used for JSON-RPC & JSONL).
pub fn extract_json_string_field(json_text: &str, key: &str) -> Option<String> {
    let toks = tokenize_json(json_text)?;
    let mut depth = 0i32;
    for i in 0..toks.len() {
        match &toks[i] {
            JsonToken::Punct('{') | JsonToken::Punct('[') => depth += 1,
            JsonToken::Punct('}') | JsonToken::Punct(']') => depth -= 1,
            JsonToken::Str(raw_k)
                if depth == 1
                    && unescape_json_string(raw_k).as_deref() == Some(key)
                    && matches!(toks.get(i + 1), Some(JsonToken::Punct(':'))) =>
            {
                if let Some(JsonToken::Str(raw_v)) = toks.get(i + 2) {
                    return unescape_json_string(raw_v);
                }
            }
            _ => {}
        }
    }
    None
}

/// Extract the raw JSON value (object, number, string, or literal) for a top-level key.
pub fn extract_json_raw_field(json_text: &str, key: &str) -> Option<String> {
    let toks = tokenize_json(json_text)?;
    let mut depth = 0i32;
    for i in 0..toks.len() {
        match &toks[i] {
            JsonToken::Punct('{') | JsonToken::Punct('[') => depth += 1,
            JsonToken::Punct('}') | JsonToken::Punct(']') => depth -= 1,
            JsonToken::Str(raw_k)
                if depth == 1
                    && unescape_json_string(raw_k).as_deref() == Some(key)
                    && matches!(toks.get(i + 1), Some(JsonToken::Punct(':'))) =>
            {
                let start = i + 2;
                let first = toks.get(start)?;
                match first {
                    JsonToken::Str(s) => return Some(s.clone()),
                    JsonToken::Number(n) => return Some(n.clone()),
                    JsonToken::Bool(b) => return Some(b.to_string()),
                    JsonToken::Null => return Some("null".to_string()),
                    JsonToken::Punct('{') | JsonToken::Punct('[') => {
                        let mut sub = 0i32;
                        let mut out = String::new();
                        for t in &toks[start..] {
                            match t {
                                JsonToken::Punct(c @ ('{' | '[')) => {
                                    sub += 1;
                                    out.push(*c);
                                }
                                JsonToken::Punct(c @ ('}' | ']')) => {
                                    sub -= 1;
                                    out.push(*c);
                                    if sub == 0 {
                                        return Some(out);
                                    }
                                }
                                JsonToken::Punct(c) => out.push(*c),
                                JsonToken::Str(s) => out.push_str(s),
                                JsonToken::Number(n) => out.push_str(n),
                                JsonToken::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
                                JsonToken::Null => out.push_str("null"),
                            }
                        }
                        return None;
                    }
                    _ => return None,
                }
            }
            _ => {}
        }
    }
    None
}
