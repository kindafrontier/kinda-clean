export { CareIcon, type SymbolName } from "./CareSymbols";

export function CareHeading({
  lead,
  accent,
}: {
  lead: string;
  accent?: string;
}) {
  return (
    <h1 className="care-heading">
      {lead}
      {accent && (
        <>
          {" "}
          <em>{accent}</em>
        </>
      )}
    </h1>
  );
}

export function ProgressLine({ done, total }: { done: number; total: number }) {
  return (
    <div
      className="care-progress"
      role="progressbar"
      aria-label="Progress"
      aria-valuenow={done}
      aria-valuemin={0}
      aria-valuemax={total}
    >
      <div style={{ transform: "scaleX(" + done / total + ")" }} />
    </div>
  );
}
