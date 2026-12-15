pub mod protection;
pub mod library;
pub mod health;
pub mod advice;
pub mod maintenance;
pub mod rules;
pub mod scanner;

pub use maintenance::{collect_maintenance_status, MaintenanceStatus, MaintenanceTask};
pub use rules::{load_rule_pack, RuleCategory, RuleDefinition, RulePack, SafetyTier};
pub use scanner::{
    build_plan_for_selection, scan_smart_care, CategorySummary, SmartCareItem, SmartCareReport,
};
