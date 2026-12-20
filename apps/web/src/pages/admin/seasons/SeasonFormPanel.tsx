import {
  LEADERBOARD_KINDS,
  SEASON_MARKETS,
  seasonCurrency,
  type Season,
  type SeasonAccountKind,
  type SeasonWrite,
} from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { messageForError } from "../../../auth/error-messages";
import { SEASON_KIND_LABELS, seasonMarketLabel, type SeasonMarket } from "../../seasons/season-display";
import {
  applyAccountKindChange,
  applyMarketChange,
  applyStartsOnChange,
  createDefaultSeasonForm,
  parseSeasonFormPayload,
  seasonToFormState,
  type SeasonFormState,
} from "./season-form";

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs focus-visible:border-ring focus-visible:outline-none";

/** A non-VN season always uses the international account, so only VN offers a choice. */
const VN_ACCOUNT_KINDS = LEADERBOARD_KINDS;

interface SeasonFormPanelProperties {
  readonly editingSeason: Season | null;
  readonly isPending: boolean;
  readonly apiError: unknown;
  readonly onSubmitPayload: (payload: SeasonWrite) => void;
  readonly onCancelEdit: () => void;
}

function SeasonFormHeader({
  editingSeason,
  onCancelEdit,
}: {
  readonly editingSeason: Season | null;
  readonly onCancelEdit: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-base font-semibold">
        {editingSeason ? `Chỉnh sửa: ${editingSeason.name}` : "Tạo mùa giải mới"}
      </h2>
      {editingSeason !== null && (
        <Button type="button" variant="outline" size="sm" onClick={onCancelEdit}>
          Hủy chỉnh sửa
        </Button>
      )}
    </div>
  );
}

interface FormFieldsProperties {
  readonly form: SeasonFormState;
  readonly setForm: React.Dispatch<React.SetStateAction<SeasonFormState>>;
}

function SeasonDateFields({ form, setForm }: FormFieldsProperties) {
  const handleStartsOn = useCallback(
    (event: ChangeEvent<HTMLInputElement>) =>
      setForm((current) => applyStartsOnChange(current, event.target.value)),
    [setForm],
  );
  const handleEndsOn = useCallback(
    (event: ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, endsOn: event.target.value, endsOnEdited: true })),
    [setForm],
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="admin-season-starts-on">Ngày bắt đầu</Label>
        <Input id="admin-season-starts-on" type="date" value={form.startsOn} onChange={handleStartsOn} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="admin-season-ends-on">Ngày kết thúc</Label>
        <Input id="admin-season-ends-on" type="date" value={form.endsOn} onChange={handleEndsOn} />
      </div>
    </div>
  );
}

function SeasonMarketAndKindFields({ form, setForm }: FormFieldsProperties) {
  const handleMarket = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      setForm((current) => applyMarketChange(current, event.target.value as SeasonMarket)),
    [setForm],
  );
  const handleAccountKind = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) =>
      setForm((current) => applyAccountKindChange(current, event.target.value as SeasonAccountKind)),
    [setForm],
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor="admin-season-market">Sàn</Label>
        <select id="admin-season-market" value={form.market} onChange={handleMarket} className={SELECT_CLASS}>
          {SEASON_MARKETS.map((market) => (
            <option key={market} value={market}>
              {seasonMarketLabel(market)}
            </option>
          ))}
        </select>
      </div>
      {form.market === "vn" && (
        <div className="space-y-1">
          <Label htmlFor="admin-season-account-kind">Loại tài khoản</Label>
          <select
            id="admin-season-account-kind"
            value={form.accountKind}
            onChange={handleAccountKind}
            className={SELECT_CLASS}
          >
            {VN_ACCOUNT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {SEASON_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

function SeasonPrimaryFields({ form, setForm }: FormFieldsProperties) {
  const handleName = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => setForm((current) => ({ ...current, name: event.target.value })),
    [setForm],
  );
  const handleInitialCash = useCallback(
    (event: ChangeEvent<HTMLInputElement>) =>
      setForm((current) => ({ ...current, initialCashText: event.target.value, initialCashEdited: true })),
    [setForm],
  );
  const handleRules = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) =>
      setForm((current) => ({ ...current, rulesText: event.target.value })),
    [setForm],
  );

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="admin-season-name">Tên mùa giải</Label>
          <Input id="admin-season-name" value={form.name} onChange={handleName} placeholder="VD: Giải Mùa Hè 2030" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="admin-season-initial-cash">Vốn ban đầu ({form.market === "vn" ? "đ" : seasonCurrency(form.market)})</Label>
          <Input
            id="admin-season-initial-cash"
            inputMode="decimal"
            value={form.initialCashText}
            onChange={handleInitialCash}
          />
        </div>
      </div>
      <SeasonMarketAndKindFields form={form} setForm={setForm} />
      <SeasonDateFields form={form} setForm={setForm} />
      <div className="space-y-1">
        <Label htmlFor="admin-season-rules">Thể lệ (JSON, tùy chọn)</Label>
        <textarea
          id="admin-season-rules"
          rows={2}
          value={form.rulesText}
          onChange={handleRules}
          placeholder='VD: {"minTrades": 5}'
          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm shadow-xs focus-visible:border-ring focus-visible:outline-none"
        />
      </div>
    </>
  );
}

export function SeasonFormPanel({
  editingSeason,
  isPending,
  apiError,
  onSubmitPayload,
  onCancelEdit,
}: SeasonFormPanelProperties) {
  const [form, setForm] = useState<SeasonFormState>(() =>
    editingSeason ? seasonToFormState(editingSeason) : createDefaultSeasonForm(),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const result = parseSeasonFormPayload(form);
      if (!result.ok) {
        setValidationError(result.error);
        return;
      }
      setValidationError(null);
      onSubmitPayload(result.payload);
    },
    [form, onSubmitPayload],
  );

  const errorMessage = validationError ?? (apiError !== null ? messageForError(apiError) : null);

  return (
    <section aria-label={editingSeason ? "Chỉnh sửa mùa giải" : "Tạo mùa giải"} className="panel space-y-3 p-4">
      <SeasonFormHeader editingSeason={editingSeason} onCancelEdit={onCancelEdit} />
      <form onSubmit={handleSubmit} className="space-y-3">
        <SeasonPrimaryFields form={form} setForm={setForm} />
        {errorMessage !== null && (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" disabled={isPending}>
            {isPending ? "Đang lưu…" : editingSeason ? "Lưu thay đổi" : "Tạo mùa giải"}
          </Button>
        </div>
      </form>
    </section>
  );
}
