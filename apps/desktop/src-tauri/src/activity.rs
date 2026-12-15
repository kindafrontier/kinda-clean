use kc_smartcare::health::{Health, health_with_apps};
use serde::Serialize;

#[derive(Serialize, Clone)]
pub struct Candidate {
    pid: u32,
    name: String,
    #[serde(skip_serializing)]
    bundle: String,
    launched: String,
    cpu: f64,
    memory: u64,
}
#[derive(Serialize)]
pub struct RunningApp {
    #[serde(flatten)]
    item: Candidate,
    icon: Option<String>,
}

#[derive(Serialize)]
pub struct Activity {
    #[serde(flatten)]
    sample: Health,
    pub candidates: Vec<Candidate>,
    apps: Vec<RunningApp>,
}

pub fn snapshot() -> Result<Activity, String> {
    #[cfg(target_os = "macos")]
    let visible = objc2::rc::autoreleasepool(|_| {
        use objc2_app_kit::{NSApplicationActivationPolicy, NSWorkspace};
        NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .filter(|app| app.activationPolicy() == NSApplicationActivationPolicy::Regular)
            .filter_map(|app| u32::try_from(app.processIdentifier()).ok())
            .collect()
    });
    #[cfg(not(target_os = "macos"))]
    let visible = std::collections::HashSet::new();
    let sample = health_with_apps(&visible).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let apps: Vec<RunningApp> = objc2::rc::autoreleasepool(|_| {
        sample
            .processes
            .iter()
            .filter(|p| visible.contains(&p.pid))
            .filter_map(|p| {
                let app = application(p.pid)?;
                let item = Candidate {
                    pid: p.pid,
                    name: app.localizedName()?.to_string(),
                    bundle: app.bundleIdentifier()?.to_string(),
                    launched: app.launchDate()?.timeIntervalSince1970().to_string(),
                    cpu: p.cpu,
                    memory: p.memory,
                };
                Some(RunningApp {
                    item,
                    icon: app_icon(&app),
                })
            })
            .collect()
    });
    #[cfg(not(target_os = "macos"))]
    let apps: Vec<RunningApp> = Vec::new();
    // Keep Smart Care's opt-in quit list separate from the wider list of visible apps.
    let candidates = apps
        .iter()
        .map(|app| &app.item)
        .filter(|p| p.cpu >= 20.0 || p.memory >= 500_000_000)
        .cloned()
        .collect();
    Ok(Activity {
        sample,
        candidates,
        apps,
    })
}

// Resolve only currently running, regular GUI applications. Icons stay on the
// device and are encoded as bounded PNGs, never as webview paths or URLs.
#[cfg(target_os = "macos")]
fn app_icon(app: &objc2_app_kit::NSRunningApplication) -> Option<String> {
    use base64::prelude::{BASE64_STANDARD, Engine as _};
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep};
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize};

    let image = app.icon()?;
    let mut rect = NSRect::new(NSPoint::new(0., 0.), NSSize::new(64., 64.));
    // SAFETY: rect is writable, and no drawing context or dictionary is passed.
    let cg = unsafe { image.CGImageForProposedRect_context_hints(&mut rect, None, None) }?;
    let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg);
    if rep.pixelsWide() > 256 || rep.pixelsHigh() > 256 {
        return None;
    }
    // SAFETY: the empty options dictionary cannot contain invalid entries.
    let data = unsafe {
        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    (data.length() <= 128 * 1024).then(|| BASE64_STANDARD.encode(data.to_vec()))
}

#[cfg(target_os = "macos")]
fn application(pid: u32) -> Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};
    if pid <= 1 || pid == std::process::id() {
        return None;
    }
    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid.try_into().ok()?)?;
    if app.isTerminated()
        || !app.isFinishedLaunching()
        || app.isActive()
        || app.activationPolicy() != NSApplicationActivationPolicy::Regular
        || matches!(
            app.bundleIdentifier()?.to_string().as_str(),
            "com.kindafrontier.clean"
                | "com.apple.finder"
                | "com.apple.systempreferences"
                | "com.apple.loginwindow"
        )
    {
        return None;
    }
    Some(app)
}

impl Activity {
    pub fn visible_apps(&self) -> Vec<Candidate> {
        self.apps.iter().map(|a| a.item.clone()).collect()
    }
}

impl Candidate {
    #[cfg(target_os = "macos")]
    fn current(&self) -> Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
        let app = application(self.pid)?;
        (app.bundleIdentifier()
            .is_some_and(|b| b.to_string() == self.bundle)
            && app
                .launchDate()
                .is_some_and(|d| d.timeIntervalSince1970().to_string() == self.launched))
        .then_some(app)
    }
    pub fn show(&self) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if objc2::rc::autoreleasepool(|_| {
            self.current().is_some_and(|app| {
                app.activateWithOptions(objc2_app_kit::NSApplicationActivationOptions::empty())
            })
        }) {
            return Ok(());
        }
        Err("Couldn’t switch to this app. Check again to refresh the list.".into())
    }
    pub fn request_quit(&self) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if objc2::rc::autoreleasepool(|_| self.current().is_some_and(|app| app.terminate())) {
            return Ok(());
        }
        Err("App changed or couldn’t quit. Check it in Activity Monitor.".into())
    }
    pub fn matches(&self, pid: u32, launched: &str) -> bool {
        self.pid == pid && self.launched == launched
    }
}
