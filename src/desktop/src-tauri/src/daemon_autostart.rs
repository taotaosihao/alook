use crate::daemon_commands::{
    daemon_endpoints_for, run_daemon, valid_machine_id, DaemonPairGuard,
    DAEMON_PAIR_IN_FLIGHT,
};
use crate::daemon_local_machines::{inspect_local_daemon_machines_in, LocalDaemonMachine};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AutostartAction {
    Install,
    Enable,
    Disable,
    Uninstall,
}

impl AutostartAction {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Install => "install",
            Self::Enable => "enable",
            Self::Disable => "disable",
            Self::Uninstall => "uninstall",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AutostartProvider {
    Launchd,
    Systemd,
    Xdg,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonAutostartStatus {
    machine_id: String,
    supported: bool,
    provider: Option<AutostartProvider>,
    installed: bool,
    enabled: bool,
    running: bool,
    issue: Option<String>,
}

pub(crate) fn autostart_args(
    machines: &[LocalDaemonMachine],
    machine_id: &str,
    owner_user_id: &str,
    base_dir: &std::path::Path,
    action: Option<&AutostartAction>,
) -> Result<Vec<String>, String> {
    if !valid_machine_id(machine_id) || owner_user_id.trim().is_empty() || owner_user_id.len() > 128
    {
        return Err("Invalid local machine identity".to_string());
    }
    let machine = machines
        .iter()
        .find(|entry| {
            entry.machine_id == machine_id && entry.owner_user_id.as_deref() == Some(owner_user_id)
        })
        .ok_or_else(|| {
            "This computer is not connected to the current account. Reconnect it first.".to_string()
        })?;
    if action
        .is_some_and(|value| matches!(value, AutostartAction::Install | AutostartAction::Enable))
        && (!machine.has_launch_record || machine.busy)
    {
        return Err("Finish reconnecting this computer before enabling startup.".to_string());
    }
    let base = base_dir
        .to_str()
        .ok_or_else(|| "Alook local data folder is unavailable".to_string())?;
    Ok(vec![
        "daemon".to_string(),
        "autostart".to_string(),
        action.map_or("status", AutostartAction::as_str).to_string(),
        "--id".to_string(),
        machine_id.to_string(),
        "--base-dir".to_string(),
        base.to_string(),
    ])
}

fn autostart_failure_message(stdout: &str, stderr: &str) -> String {
    let envelope = serde_json::from_str::<serde_json::Value>(stdout).ok();
    let message = envelope.as_ref().and_then(|value| value.get("error"))
        .and_then(serde_json::Value::as_str).unwrap_or(stderr).to_lowercase();
    let readable = if message.contains("permission") || message.contains("access denied") || message.contains("eacces") || message.contains("eperm") {
        "Startup permission denied. Check this computer's service permissions."
    } else if message.contains("executable") || message.contains("enoent") {
        "Startup executable is unavailable. Reinstall Alook and try again."
    } else if message.contains("unrelated") || message.contains("does not belong") {
        "An unrelated startup entry already exists; it was preserved."
    } else if message.contains("being changed") || message.contains("in progress") {
        "A local startup change is in progress. Try again shortly."
    } else if message.contains("missing") || message.contains("not registered") || message.contains("repair") {
        "Startup registration needs repair. Reinstall startup."
    } else {
        "Could not update the local startup service. Check this computer's service configuration and try again."
    };
    readable.to_string()
}

fn parse_status(output: &str, machine_id: &str) -> Result<DaemonAutostartStatus, String> {
    #[derive(Deserialize)]
    struct Envelope {
        success: DaemonAutostartStatus,
    }
    let raw: serde_json::Value = serde_json::from_str(output).map_err(|_| {
        "Alook returned an invalid startup status. Update Alook and try again.".to_string()
    })?;
    if raw
        .get("error")
        .and_then(serde_json::Value::as_str)
        .is_some()
    {
        return Err(autostart_failure_message(output, ""));
    }
    let status = serde_json::from_str::<Envelope>(output)
        .map_err(|_| {
            "Alook returned an invalid startup status. Update Alook and try again.".to_string()
        })?
        .success;
    if status.machine_id != machine_id || (status.enabled && !status.installed) {
        return Err("Alook returned a startup status for a different machine".to_string());
    }
    Ok(status)
}

async fn invoke_autostart(
    machine_id: String,
    owner_user_id: String,
    action: Option<AutostartAction>,
) -> Result<DaemonAutostartStatus, String> {
    let _operation = if action.is_some() {
        Some(
            DaemonPairGuard::acquire(&DAEMON_PAIR_IN_FLIGHT).ok_or_else(|| {
                "A local machine change is in progress. Try again shortly.".to_string()
            })?,
        )
    } else {
        None
    };
    let base_dir = crate::local_bridge::resolve_daemon_data_dir()
        .ok_or_else(|| "Alook local data folder is unavailable".to_string())?;
    let (server, ws) = daemon_endpoints_for(tauri::is_dev());
    let machines = inspect_local_daemon_machines_in(&base_dir, server, ws, false);
    let args = autostart_args(
        &machines,
        &machine_id,
        &owner_user_id,
        &base_dir,
        action.as_ref(),
    )?;
    let output = run_daemon(&args).await.map_err(|message| autostart_failure_message("", &message))?;
    if !output.success {
        return Err(autostart_failure_message(&output.stdout, &output.stderr));
    }
    parse_status(&output.stdout, &machine_id)
}

#[tauri::command]
pub async fn daemon_autostart_status(
    window: tauri::WebviewWindow,
    machine_id: String,
    owner_user_id: String,
) -> Result<DaemonAutostartStatus, String> {
    crate::native_command_guard::guard(&window)?;
    invoke_autostart(machine_id, owner_user_id, None).await
}

#[tauri::command]
pub async fn daemon_autostart_change(
    window: tauri::WebviewWindow,
    machine_id: String,
    owner_user_id: String,
    action: AutostartAction,
) -> Result<DaemonAutostartStatus, String> {
    crate::native_command_guard::guard(&window)?;
    invoke_autostart(machine_id, owner_user_id, Some(action)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn machine() -> LocalDaemonMachine {
        LocalDaemonMachine {
            machine_id: "cm_startup_owned_123".to_string(),
            owner_user_id: Some("owner".to_string()),
            running: true,
            busy: false,
            has_launch_record: true,
        }
    }
    #[test]
    fn scopes_control_to_the_local_owner_and_constructs_fixed_arguments() {
        let entry = machine();
        let dir = std::path::Path::new("/home/test/space data");
        let args = autostart_args(
            &[entry.clone()],
            &entry.machine_id,
            "owner",
            dir,
            Some(&AutostartAction::Enable),
        )
        .unwrap();
        assert_eq!(
            args,
            [
                "daemon",
                "autostart",
                "enable",
                "--id",
                "cm_startup_owned_123",
                "--base-dir",
                "/home/test/space data"
            ]
        );
        assert!(autostart_args(
            &[entry.clone()],
            &entry.machine_id,
            "another-owner",
            dir,
            None
        )
        .is_err());
        assert!(autostart_args(&[entry.clone()], "cm_other_1234567", "owner", dir, None).is_err());
        assert!(autostart_args(&[entry.clone()], "../escape", "owner", dir, None).is_err());
        let legacy = LocalDaemonMachine {
            owner_user_id: None,
            ..entry.clone()
        };
        assert!(autostart_args(&[legacy], &entry.machine_id, "owner", dir, None).is_err());
        let busy = LocalDaemonMachine {
            busy: true,
            ..entry.clone()
        };
        assert!(autostart_args(
            &[busy],
            &entry.machine_id,
            "owner",
            dir,
            Some(&AutostartAction::Install)
        )
        .is_err());
    }
    #[test]
    fn startup_errors_keep_local_causes_without_paths_or_credentials() {
        for (error, expected) in [
            ("EACCES /Users/private/token-secret", "permission denied"),
            ("Startup executable is unavailable: /Users/private/alook", "executable is unavailable"),
            ("launchctl could not update Alook startup: private-token", "local startup service"),
            ("An unrelated loaded startup entry already exists", "unrelated startup entry"),
        ] {
            let output = serde_json::json!({ "error": error }).to_string();
            let message = autostart_failure_message(&output, "");
            assert!(message.contains(expected));
            assert!(!message.contains("/Users"));
            assert!(!message.contains("private-token"));
            assert!(!message.contains("Check your connection"));
        }
        assert!(autostart_failure_message("", "Operation not permitted (EPERM)").contains("permission denied"));
    }
    #[test]
    fn rejects_unknown_actions_and_invalid_or_mismatched_status() {
        assert!(serde_json::from_str::<AutostartAction>("\"shell\"").is_err());
        assert!(parse_status("{}", "cm_startup_owned_123").is_err());
        assert!(parse_status(
            r#"{"error":"Startup permission denied"}"#,
            "cm_startup_owned_123"
        )
        .unwrap_err()
        .contains("Startup permission denied"));
        let response = r#"{"success":{"machineId":"cm_startup_owned_123","supported":true,"provider":"launchd","installed":true,"enabled":true,"running":true,"issue":null}}"#;
        assert!(parse_status(response, "cm_other_12345678").is_err());
        assert!(
            parse_status(response, "cm_startup_owned_123")
                .unwrap()
                .enabled
        );
    }
}
