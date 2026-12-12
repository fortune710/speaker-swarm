import { PanelCard } from "@/components/ui/PanelCard";

/** Measured localization error versus a tape measure, in meters. */
export function LocalizationField({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (meters: number | undefined) => void;
}) {
  return (
    <PanelCard id="panel-localization" title="Calibration">
      <label className="block text-sm text-muted">
        Localization error vs tape (m)
        <input
          type="number"
          step="0.01"
          min="0"
          placeholder="0.40"
          defaultValue={value ?? ""}
          className="mt-1 w-full max-w-xs rounded-md bg-elevated px-3 py-2 text-ink inset-ring"
          onBlur={(e) => {
            const raw = e.target.value.trim();
            // Blank means "not measured"; an explicit 0 is still valid.
            if (raw === "") {
              onChange(undefined);
              return;
            }
            const v = Number(raw);
            if (Number.isFinite(v) && v >= 0) onChange(v);
          }}
        />
      </label>
    </PanelCard>
  );
}
