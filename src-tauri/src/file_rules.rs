use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

pub const CATALOG_FILE: &str = ".workreport-files.json";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub directory: String,
    pub filename_template: String,
}

fn valid_date(date: &str) -> Result<(), String> {
    if date.len() != 8
        || !date.bytes().all(|value| value.is_ascii_digit())
        || NaiveDate::parse_from_str(date, "%Y%m%d").is_err()
    {
        return Err("文件日期无效，应为 YYYYMMDD".into());
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct Context {
    pub date: String,
    pub start_date: String,
    pub end_date: String,
    pub stamp: String,
}

impl Context {
    pub fn report(start: &str, end: &str, stamp: &str) -> Result<Self, String> {
        valid_date(start)?;
        valid_date(end)?;
        if start > end
            || stamp.len() != 15
            || NaiveDateTime::parse_from_str(stamp, "%Y%m%d_%H%M%S").is_err()
        {
            return Err("报告日期或生成时间无效".into());
        }
        Ok(Self {
            date: stamp[..8].into(),
            start_date: start.into(),
            end_date: end.into(),
            stamp: stamp.into(),
        })
    }

    fn value(&self, token: &str) -> Option<&str> {
        Some(match token {
            "date" => &self.date,
            "YYYY" => &self.date[..4],
            "MM" => &self.date[4..6],
            "DD" => &self.date[6..],
            "time" => &self.stamp[9..],
            "HH" => &self.stamp[9..11],
            "mm" => &self.stamp[11..13],
            "ss" => &self.stamp[13..],
            "startDate" => &self.start_date,
            "endDate" => &self.end_date,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug)]
enum Part {
    Literal(String),
    Token(String),
}

fn pattern(template: &str) -> Result<Vec<Part>, String> {
    if template.trim().is_empty() || template.len() > 240 {
        return Err("请填写有效的文件名规则（不含扩展名）".into());
    }
    let mut parts = Vec::new();
    let mut remaining = template;
    while !remaining.is_empty() {
        if let Some(index) = remaining.find(['{', '}']) {
            if index > 0 {
                parts.push(Part::Literal(remaining[..index].into()));
                remaining = &remaining[index..];
            }
            if remaining.starts_with('}') {
                return Err("文件名日期占位符的大括号不匹配".into());
            }
            let end = remaining
                .find('}')
                .ok_or("文件名日期占位符的大括号不匹配")?;
            let token = &remaining[1..end];
            if ![
                "date",
                "YYYY",
                "MM",
                "DD",
                "time",
                "HH",
                "mm",
                "ss",
                "startDate",
                "endDate",
            ]
            .contains(&token)
            {
                return Err(format!("不支持的日期占位符：{{{token}}}"));
            }
            parts.push(Part::Token(token.into()));
            remaining = &remaining[end + 1..];
        } else {
            parts.push(Part::Literal(remaining.into()));
            break;
        }
    }
    Ok(parts)
}

fn valid_component(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.starts_with('.')
        && !value.ends_with(['.', ' '])
        && !value
            .chars()
            .any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
        && value.len() <= 240
        && ![
            "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
            "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
        ]
        .contains(
            &value
                .split('.')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
        )
}

pub fn render_filename(rule: &Rule, context: &Context, extension: &str) -> Result<String, String> {
    if !["md", "txt", "xlsx"].contains(&extension) {
        return Err("不支持的文件格式".into());
    }
    let mut stem = String::new();
    for part in pattern(&rule.filename_template)? {
        match part {
            Part::Literal(value) => stem.push_str(&value),
            Part::Token(token) => stem.push_str(context.value(&token).ok_or("无效的日期占位符")?),
        }
    }
    if !valid_component(&stem) || stem.len() + extension.len() + 1 > 240 {
        return Err("生成的文件名过长或含有非法字符".into());
    }
    if [".md", ".txt", ".xlsx"]
        .iter()
        .any(|extension| rule.filename_template.to_lowercase().ends_with(extension))
    {
        return Err("文件名规则不需要填写扩展名".into());
    }
    Ok(format!("{stem}.{extension}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_allow_literal_dates_and_preserve_default_names() {
        let context = Context::report("20261001", "20261031", "20261031_203045").unwrap();
        let default_rule = Rule {
            directory: "excel".into(),
            filename_template: "总结_{startDate}-{endDate}_{date}_{time}".into(),
        };
        assert_eq!(
            render_filename(&default_rule, &context, "xlsx").unwrap(),
            "总结_20261001-20261031_20261031_203045.xlsx"
        );
        let rule = Rule {
            directory: "日报".into(),
            filename_template: "工作日报_{YYYY}年{MM}月{DD}日".into(),
        };
        assert_eq!(
            render_filename(&rule, &context, "md").unwrap(),
            "工作日报_2026年10月31日.md"
        );
    }
}
