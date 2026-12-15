import { useState } from "react";
import ActionBar from "./ActionBar.tsx";
import { expectedCap } from "./faces/cluster.ts";
import type { ScanMode } from "./faces/storage.ts";

export type ScanStatus = {
  pending: Record<ScanMode, number>;
  mode: ScanMode | null;
  expected: number | null;
  people: number;
  wordSearch: boolean;
};

type Props = {
  status: ScanStatus;
  photoCount: number;
  onMode: (mode: ScanMode) => void;
  onExpected: (n: number | null) => void;
  onWordSearch: (on: boolean) => void;
  onStart: () => void;
  onResults: () => void;
  onBack: () => void;
};

// Measured on a laptop GPU with 512px thumbnails; outfits run on the CPU.
const SECONDS_PER_PHOTO: Record<ScanMode, number> = {
  faces: 0.1,
  outfits: 2.3,
};

function duration(photos: number, mode: ScanMode): string {
  const minutes = Math.round((photos * SECONDS_PER_PHOTO[mode]) / 60);
  return minutes < 1 ? "under a minute" : `about ${minutes} min`;
}

export default function ScanOptions({
  status,
  photoCount,
  onMode,
  onExpected,
  onWordSearch,
  onStart,
  onResults,
  onBack,
}: Props) {
  const { pending, mode, expected, people } = status;
  const unscanned = mode ? pending[mode] : photoCount;
  const upToDate = mode !== null && unscanned === 0;
  return (
    <>
      <section className="card step-card">
        <h2>How should people be found?</h2>
        <ScanModeChoice mode={mode} pending={pending} onChange={onMode} />
        <HeadCount
          key={expected ?? "none"}
          expected={expected}
          found={people}
          onSave={onExpected}
        />
        <WordSearchChoice on={status.wordSearch} onChange={onWordSearch} />
        <p className="hint">
          Everything runs in this browser. Photos and names stay on this device.
        </p>
      </section>
      <ActionBar
        title={
          !mode
            ? "Choose an option"
            : upToDate
              ? "All photos scanned"
              : `${unscanned} photos · ${duration(unscanned, mode)}`
        }
        detail={
          !mode
            ? "Faces only is right for most events."
            : upToDate
              ? "Nothing new to scan."
              : "Keep this tab open while it runs."
        }
      >
        <button type="button" className="link" onClick={onBack}>
          Back
        </button>
        {upToDate ? (
          <button type="button" onClick={onResults}>
            See results
          </button>
        ) : (
          <button type="button" onClick={onStart} disabled={!mode}>
            Find people
          </button>
        )}
      </ActionBar>
    </>
  );
}

type ScanModeProps = {
  mode: ScanMode | null;
  pending: Record<ScanMode, number>;
  onChange: (mode: ScanMode) => void;
};

function ScanModeChoice({ mode, pending, onChange }: ScanModeProps) {
  const options: { value: ScanMode; label: string; detail: string }[] = [
    {
      value: "faces",
      label: "Faces only",
      detail: "Fast. Finds people whose face is visible.",
    },
    {
      value: "outfits",
      label: "Faces and outfits (experimental)",
      detail:
        "Much slower and downloads about 30 MB more. Tries to find people from behind by their clothes, but rarely does so yet.",
    },
  ];
  return (
    <fieldset className="scan-mode">
      <legend className="visually-hidden">Scan mode</legend>
      {options.map((o) => (
        <label
          key={o.value}
          className={mode === o.value ? "is-checked" : undefined}
        >
          <input
            type="radio"
            name="scan-mode"
            checked={mode === o.value}
            onChange={() => onChange(o.value)}
          />
          <span>
            <strong>{o.label}</strong>
            <span className="scan-time">
              {pending[o.value] > 0
                ? duration(pending[o.value], o.value)
                : "nothing left to scan"}
            </span>
            <span className="hint">{o.detail}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export const WORD_SEARCH_COST = "Downloads about 300 MB once.";

function WordSearchChoice({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <fieldset className="scan-mode">
      <legend className="visually-hidden">Search</legend>
      <label className={on ? "is-checked" : undefined}>
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          <strong>Also make photos searchable by words</strong>
          <span className="hint">
            Find photos by what is in them, like “cake” or “rings close-up”.{" "}
            {WORD_SEARCH_COST} You can still filter by people without it.
          </span>
        </span>
      </label>
    </fieldset>
  );
}

type HeadCountProps = {
  expected: number | null;
  found: number;
  onSave: (n: number | null) => void;
};

function HeadCount({ expected, found, onSave }: HeadCountProps) {
  const [value, setValue] = useState(expected ? String(expected) : "");
  const save = () => {
    const n = Number.parseInt(value, 10);
    const next = Number.isFinite(n) && n > 0 ? n : null;
    if (next !== expected) onSave(next);
  };
  const over = expected !== null && found > expectedCap(expected);
  return (
    <form
      className="person-row head-count"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label htmlFor="head-count">About how many people were there?</label>
      <input
        id="head-count"
        type="number"
        min={1}
        inputMode="numeric"
        value={value}
        placeholder="Optional"
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
      />
      <span className="hint">
        {expected === null
          ? "Helps grouping split or join people to match."
          : over
            ? `${found} people found: check the “Same person?” suggestions.`
            : "Grouping aims for this, up to 10% more."}
      </span>
    </form>
  );
}
