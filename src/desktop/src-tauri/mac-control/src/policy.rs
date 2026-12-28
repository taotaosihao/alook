//! Decides on the device which steps need the owner. Android keeps the same rules in ScreenPolicy.kt.

const CHINESE: &[&str] = &[
    "发送",
    "发出",
    "群发",
    "发红包",
    "塞钱",
    "支付",
    "付款",
    "转账",
    "充值",
    "提现",
    "购买",
    "抢购",
    "下单",
    "提交",
    "删除",
    "移除",
    "清空",
    "抹掉",
    "卸载",
    "注销",
    "退出登录",
    "发布",
    "发表",
    "拨打",
    "呼叫",
    "语音通话",
    "视频通话",
    "授权",
    "允许",
];
const CHINESE_NEGATIONS: &[&str] = &["已", "未", "不", "取消", "正在", "停止"];
const ENGLISH: &[&str] = &[
    "send",
    "pay",
    "buy",
    "purchase",
    "checkout",
    "transfer",
    "delete",
    "remove",
    "erase",
    "uninstall",
    "publish",
    "post",
    "submit",
    "call",
    "authorize",
    "allow",
];
const ENGLISH_PHRASES: &[&str] = &["place order", "sign out", "log out", "empty trash"];
const ENGLISH_NEGATIONS: &[&str] = &["not", "t", "dont", "cancel", "never"];
const RESOURCES: &[&str] = &[
    "send", "pay", "delete", "remove", "transfer", "purchase", "checkout",
];
const AGREE: &[&str] = &[
    "确定", "确认", "好", "好的", "是", "继续", "ok", "yes", "confirm", "continue", "done", "完成",
];
const LOOKUPS: &[&str] = &[
    "search",
    "搜索",
    "查找",
    "url",
    "网址",
    "地址栏",
    "address bar",
];
const SAFE_KEYS: &[&str] = &[
    "escape",
    "tab",
    "delete",
    "space",
    "up",
    "down",
    "left",
    "right",
    "page_up",
    "page_down",
    "cmd+a",
    "cmd+c",
    "cmd+v",
    "cmd+x",
    "cmd+z",
    "cmd+f",
    "cmd+l",
    "cmd+n",
    "cmd+t",
    "cmd+s",
];
const SHORT_CHINESE: usize = 16;
const SHORT_ENGLISH: usize = 40;
const DIALOG_ELEMENTS: usize = 20;

fn words(text: &str) -> Vec<&str> {
    text.split(|c: char| !c.is_ascii_lowercase())
        .filter(|word| !word.is_empty())
        .collect()
}

pub fn sensitive(text: &str, any_length: bool) -> bool {
    let label = text.trim().to_lowercase();
    let length = label.chars().count();
    if (any_length || length <= SHORT_CHINESE)
        && CHINESE.iter().any(|word| {
            label.match_indices(word).any(|(at, _)| {
                !CHINESE_NEGATIONS
                    .iter()
                    .any(|negation| label[..at].ends_with(negation))
            })
        })
    {
        return true;
    }
    if !any_length && length > SHORT_ENGLISH {
        return false;
    }
    let words = words(&label);
    if words.iter().enumerate().any(|(at, word)| {
        ENGLISH.contains(word) && !(at > 0 && ENGLISH_NEGATIONS.contains(&words[at - 1]))
    }) {
        return true;
    }
    let joined = format!(" {} ", words.join(" "));
    ENGLISH_PHRASES
        .iter()
        .any(|phrase| joined.contains(&format!(" {phrase} ")))
}

fn sensitive_resource(resource: &str) -> bool {
    let mut split = String::new();
    let mut lower = false;
    for c in resource.rsplit('/').next().unwrap_or("").chars() {
        if c.is_ascii_uppercase() && lower {
            split.push('_');
        }
        lower = c.is_ascii_lowercase();
        split.push(c.to_ascii_lowercase());
    }
    words(&split).iter().any(|word| RESOURCES.contains(word))
}

/// `names` label the pressed element, `screen` the rest of its window, `draft` is unsent text in the focused field.
pub fn press_needs_owner(names: &[String], resource: &str, screen: &[String], draft: bool) -> bool {
    let labels: Vec<&String> = names
        .iter()
        .filter(|name| !name.trim().is_empty())
        .collect();
    if labels.iter().any(|name| sensitive(name, false)) || sensitive_resource(resource) {
        return true;
    }
    if labels.is_empty() {
        return draft;
    }
    labels
        .iter()
        .any(|name| AGREE.contains(&name.trim().to_lowercase().as_str()))
        && screen.len() <= DIALOG_ELEMENTS
        && screen.iter().any(|text| sensitive(text, true))
}

pub fn submit_needs_owner(search: bool, names: &[String]) -> bool {
    !search
        && !names.iter().any(|name| {
            let name = name.to_lowercase();
            LOOKUPS.iter().any(|word| name.contains(word))
        })
}

pub fn safe_key(key: &str) -> bool {
    SAFE_KEYS.contains(&key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(name: &str) -> bool {
        press_needs_owner(&[name.to_string()], "", &[], false)
    }

    fn all(texts: &[&str]) -> Vec<String> {
        texts.iter().map(|text| text.to_string()).collect()
    }

    #[test]
    fn asks_before_sending_paying_and_deleting() {
        for name in [
            "发送",
            "发送给朋友",
            "立即支付",
            "确认付款",
            "删除",
            "退出登录",
            "提交订单",
            "允许",
            "Send",
            "Pay now",
            "Delete chat",
            "Place order",
            "Log out",
            "Allow",
        ] {
            assert!(press(name), "{name}");
        }
        assert!(press_needs_owner(&[], "btnSend", &[], false));
        assert!(press_needs_owner(&[], "send_button", &[], false));
    }

    #[test]
    fn ordinary_steps_do_not_ask() {
        for name in [
            "已发送",
            "未付款",
            "取消发送",
            "不允许",
            "张三",
            "设置",
            "Settings",
            "Sender",
            "Don't allow",
            "Cancel delete",
            "Payments",
            "昨天那份文件我已经看过了，记得把旧的那一版删除，然后告诉我一声",
        ] {
            assert!(!press(name), "{name}");
        }
        assert!(!press_needs_owner(&[], "sender_name", &[], false));
    }

    #[test]
    fn nameless_buttons_ask_only_with_a_draft() {
        assert!(press_needs_owner(&[], "", &[], true));
        assert!(!press_needs_owner(&[], "", &[], false));
        assert!(!press_needs_owner(&all(&["Emoji"]), "", &[], true));
    }

    #[test]
    fn agreeing_to_a_dangerous_question_asks() {
        assert!(press_needs_owner(
            &all(&["确定"]),
            "",
            &all(&["要删除这段聊天记录吗？", "取消"]),
            false
        ));
        assert!(press_needs_owner(
            &all(&["OK"]),
            "",
            &all(&["Delete this file?", "Cancel"]),
            false
        ));
        assert!(!press_needs_owner(
            &all(&["确定"]),
            "",
            &all(&["选择日期", "取消"]),
            false
        ));
        assert!(!press_needs_owner(
            &all(&["确定"]),
            "",
            &all(&["删除"; 30]),
            false
        ));
    }

    #[test]
    fn enter_asks_unless_it_searches() {
        assert!(!submit_needs_owner(true, &[]));
        assert!(!submit_needs_owner(false, &all(&["搜索"])));
        assert!(submit_needs_owner(false, &all(&["Message"])));
        assert!(safe_key("cmd+c") && !safe_key("cmd+enter") && !safe_key("cmd+q"));
    }
}
