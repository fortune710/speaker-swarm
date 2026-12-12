import { Switch } from "@/components/ui/Switch";

export function ThrowToggle({
  allowed,
  disabled,
  onChange,
}: {
  allowed: boolean;
  disabled?: boolean;
  onChange: (allowed: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted">
      <span>Throwing</span>
      <Switch label="Allow throwing" checked={allowed} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}
