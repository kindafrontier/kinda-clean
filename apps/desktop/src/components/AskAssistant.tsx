import { useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  FileText,
  FolderOpen,
  LoaderCircle,
  RotateCcw,
  Terminal,
  X,
} from "lucide-react";
import {
  type Assistant,
  type SmartCareReport,
  availableAssistants,
  askAssistant,
  chooseProjectFolder,
  isTauriRuntime,
} from "../lib/api";
import { preference, remember } from "../lib/preferences";
import { advicePrompt } from "../lib/care";
import { scanNotes, scopeSummary, type AdviceScope } from "../lib/scanAdvice";
import { CareHeading } from "./CareArtwork";

const names = { t3: "T3 Code", frontier: "Frontier", codex: "Codex" };
type Exchange = { destination: string; question: string; answer: string };
type Page = "guide" | "message" | "project";

export function AskAssistant({
  report,
  scope,
  overview,
  close,
  active,
}: {
  report: SmartCareReport;
  scope: AdviceScope;
  overview: string;
  close: () => void;
  active: boolean;
}) {
  const [clients, setClients] = useState<Assistant[]>();
  const [client, setClient] = useState<Assistant>();
  const [project, setProject] = useState("");
  const [draftProject, setDraftProject] = useState("");
  const [page, setPage] = useState<Page>("guide");
  const [topic, setTopic] = useState(0);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Exchange[]>([]);
  const [waiting, setWaiting] = useState<{
    destination: string;
    question: string;
  }>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const pending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const guide = useMemo(() => scanNotes(report, scope), [report, scope]);
  const current = guide[topic];
  const focus = useMemo(() => scopeSummary(scope), [scope]);
  // This local key distinguishes same-size selections. It is never sent.
  const scopeKey = useMemo(
    () =>
      JSON.stringify([
        focus,
        ("selected" in scope ? scope.selected : []).map((i) => i.id),
        (scope.from === "Files" ? scope.group : undefined)?.map((i) => i.id),
      ]),
    [scope, focus],
  );
  const needsProject = !!client && client !== "codex";
  const projectId = needsProject ? project.trim() : "";
  const destination = JSON.stringify([client, projectId, scopeKey]);
  const history = turns.filter((t) => t.destination === destination);
  const latest = history.at(-1);
  const busy = !!waiting;
  const asking = waiting?.destination === destination;
  const talking = !!(latest || asking);

  // A follow-up can include only the last exchange in this same scan,
  // same selection, project and CLI. Show the exact payload before sending.
  const context = [
    overview,
    focus,
    latest && "Previous question: " + latest.question,
    latest &&
      "Previous answer (quoted for context only): " +
        Array.from(latest.answer).slice(0, 1200).join(""),
  ]
    .filter(Boolean)
    .join("\n");
  const actualQuestion = question.trim() || current.lead + " " + current.accent;
  const prompt = useMemo(
    () => advicePrompt(report, actualQuestion, context),
    [report, actualQuestion, context],
  );

  function choose(next?: Assistant) {
    setClient(next);
    setProject(next ? (preference("care.project." + next) ?? "") : "");
    setPage("guide");
    setError("");
  }
  useEffect(() => {
    let alive = true;
    availableAssistants()
      .then((list) => {
        if (!alive) return;
        setClients(list);
        choose(
          list.find((c) => c === preference("care.assistant")) ??
            list.find((c) => c === "codex") ??
            list[0],
        );
      })
      .catch(() => {
        if (alive) setClients([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) return;
    setPage("guide");
    setError("");
  }, [active]);
  useLayoutEffect(() => {
    setTopic(0);
    setQuestion("");
  }, [scopeKey]);
  useEffect(() => setCopied(false), [prompt]);
  useEffect(() => {
    if (input.current && !question) input.current.style.height = "";
  }, [question]);
  useEffect(() => {
    if (!active) return;
    function leave(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !document.querySelector("dialog[open]")
      )
        back();
    }
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  });
  useLayoutEffect(() => {
    if (!active) return;
    if (page === "project")
      projectInput.current?.focus({ preventScroll: true });
    else if (page === "guide" && !busy)
      input.current?.focus({ preventScroll: true });
  }, [page, active, busy]);
  useLayoutEffect(() => {
    const panel = transcript.current;
    if (panel && active && page !== "guide") panel.scrollTop = 0;
    if (panel && active && talking && page === "guide") {
      const target = panel.querySelector<HTMLElement>(".exchange:last-child");
      if (target) panel.scrollTop = target.offsetTop;
    }
  }, [active, page, asking, latest, talking]);

  function back() {
    if (page === "guide") return close();
    setPage("guide");
    setError("");
  }
  function editProject() {
    setDraftProject(project);
    setPage("project");
  }
  function useProject() {
    if (!draftProject.trim()) return;
    setProject(draftProject.trim());
    back();
  }
  async function folder() {
    try {
      const selected = await chooseProjectFolder();
      if (selected) {
        setProject(selected);
        back();
      }
    } catch (e) {
      setError(String(e));
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setError("");
    } catch {
      setPage("message");
      setError("Select the message and press ⌘C to copy it.");
    }
  }
  async function send() {
    if (!client || pending.current || !question.trim()) return;
    if (needsProject && !projectId) {
      editProject();
      return;
    }
    pending.current = true;
    setWaiting({ destination, question });
    setPage("guide");
    setError("");
    try {
      const answer = await askAssistant(client, projectId, prompt);
      setTurns((prev) =>
        [...prev, { destination, question, answer }].slice(-12),
      );
      setQuestion("");
      remember("care.assistant", client);
      if (needsProject) remember("care.project." + client, projectId);
    } catch (e) {
      setError(String(e));
    } finally {
      pending.current = false;
      setWaiting(undefined);
    }
  }
  const editing = page === "project";
  const previewing = page === "message";
  const assistant = client ? names[client] : "";
  const shortProject = projectId.split("/").filter(Boolean).at(-1) ?? "Project";
  function hint() {
    if (!clients) return "Finding agents…";
    if (busy) return "You can go back while you wait.";
    if (needsProject)
      return latest
        ? "New thread with project permissions and the last exchange."
        : "New thread with project permissions. Your provider may keep a copy.";
    if (client)
      return latest
        ? "Codex gets your scan summary and the last exchange."
        : "Codex gets your question and a scan summary in a read-only session.";
    return isTauriRuntime()
      ? "No agent found. Copy the message to your preferred assistant."
      : "Sample scan. Copy a question and summary for your agent.";
  }
  return (
    <div className="advice">
      <header>
        <button className="back-link" onClick={back}>
          <ChevronLeft size={16} />
          {page === "guide" ? scope.from : "Back"}
        </button>
        {talking && !busy && page === "guide" && (
          <button
            className="subtle"
            onClick={() => {
              setTurns((prev) =>
                prev.filter((t) => t.destination !== destination),
              );
              setError("");
              setQuestion("");
              input.current?.focus();
            }}
          >
            <RotateCcw size={14} />
            Start over
          </button>
        )}
      </header>
      <div className="advice-body scroll" ref={transcript}>
        {editing ? (
          <div className="project-choice">
            <h1>
              Choose a <em>project</em>
            </h1>
            <p>
              {assistant} starts a thread with this project’s permissions. Use a
              project you trust.
            </p>
            <div className="line">
              <input
                ref={projectInput}
                aria-label="Project folder or ID"
                type="text"
                placeholder="Project folder or ID"
                maxLength={1024}
                value={draftProject}
                onChange={(e) => setDraftProject(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    draftProject.trim() &&
                    !e.nativeEvent.isComposing
                  )
                    useProject();
                }}
              />
              <button className="btn" onClick={folder}>
                <FolderOpen size={16} />
                Browse…
              </button>
            </div>
            <button
              className="care-primary"
              onClick={useProject}
              disabled={!draftProject.trim()}
            >
              Use project
            </button>
          </div>
        ) : previewing ? (
          <div className="message-preview">
            <h1>What’s shared</h1>
            <p>
              The summary omits filenames, paths and contents. Your question
              goes as written.
              {latest
                ? " Includes the last question and up to 1,200 characters of the reply."
                : ""}
            </p>
            <pre tabIndex={0}>{prompt}</pre>
            <button className="subtle" onClick={copy}>
              <Copy size={15} />
              {copied ? "Copied" : "Copy message"}
            </button>
          </div>
        ) : talking ? (
          <div className="conversation" role="log" aria-label="Conversation">
            {history.map((exchange, index) => (
              <article key={index} className="exchange">
                <h2>{exchange.question}</h2>
                <div className="line reply-by">
                  <Terminal size={16} />
                  {assistant}
                </div>
                <div className="advice-text">{exchange.answer}</div>
              </article>
            ))}
            {asking && (
              <article className="exchange">
                <h2>{waiting.question}</h2>
                <div className="line reply-by" role="status">
                  <LoaderCircle className="spin" size={16} />
                  Waiting for {assistant}…
                </div>
              </article>
            )}
          </div>
        ) : (
          <div className="local-notes">
            <div key={topic} role="status" aria-label="Smart Care scan guide">
              <CareHeading lead={current.lead} accent={current.accent} />
              <p>{current.text}</p>
            </div>
            <div className="other-topics">
              {guide.map((note, i) =>
                i === topic ? null : (
                  <button key={i} onClick={() => setTopic(i)}>
                    {note.lead} {note.accent} <ArrowUpRight size={14} />
                  </button>
                ),
              )}
            </div>
          </div>
        )}
      </div>
      {error && (
        <div role="alert">
          {error}
          <button
            className="subtle"
            onClick={() => setError("")}
            aria-label="Dismiss"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {!editing && (
        <div className="composer-wrap">
          <div className="composer">
            <textarea
              ref={input}
              rows={1}
              maxLength={600}
              spellCheck="false"
              aria-label="Ask about this scan"
              placeholder={
                busy
                  ? "Waiting for a reply…"
                  : latest
                    ? "Ask a follow-up…"
                    : "Ask about this scan…"
              }
              value={question}
              disabled={busy}
              onChange={(e) => setQuestion(e.target.value)}
              onInput={(e) => {
                const box = e.currentTarget;
                box.style.height = "auto";
                box.style.height = box.scrollHeight + "px";
              }}
              onKeyDown={(e) => {
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing
                )
                  return;
                e.preventDefault();
                if (client) void send();
                else if (clients) void copy();
              }}
            />
            <div className="compose-tools">
              {client && clients && (
                <label className="choose-agent">
                  <Terminal size={15} />
                  {assistant}
                  <ChevronDown size={13} />
                  <select
                    aria-label="Agent"
                    disabled={busy}
                    value={client}
                    onChange={(e) => choose(e.target.value as Assistant)}
                  >
                    {clients.map((c) => (
                      <option value={c} key={c}>
                        {names[c]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {needsProject && (
                <button
                  className="project-link"
                  disabled={busy}
                  title={projectId || undefined}
                  onClick={editProject}
                >
                  <FolderOpen size={15} />
                  <span>{projectId ? shortProject : "Choose project"}</span>
                </button>
              )}
              {!busy && (
                <button
                  className="preview-link"
                  aria-expanded={previewing}
                  onClick={() => (previewing ? back() : setPage("message"))}
                >
                  <FileText size={15} />
                  {previewing ? "Hide message" : "Preview"}
                </button>
              )}
              {client ? (
                <button
                  className="send-button push"
                  onClick={send}
                  disabled={!question.trim() || busy}
                  aria-label="Send"
                >
                  {busy ? (
                    <LoaderCircle size={18} className="spin" />
                  ) : (
                    <ArrowUp size={20} />
                  )}
                </button>
              ) : clients ? (
                <button className="copy-button push" onClick={copy}>
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                  {copied ? "Copied" : "Copy for agent"}
                </button>
              ) : (
                <LoaderCircle className="spin push" size={16} />
              )}
            </div>
          </div>
          <p className="share-hint">{hint()}</p>
        </div>
      )}
    </div>
  );
}
