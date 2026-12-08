import type { SavedScreen, ScreenQuery } from "@gemtrade/contracts";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { messageForError } from "../../auth/error-messages";
import { useSavedScreenMutations, useSavedScreens } from "./use-screener";

interface SavedScreensPanelProperties {
  readonly currentQuery: ScreenQuery;
  readonly onLoadQuery: (query: ScreenQuery) => void;
}

interface RenameFormProperties {
  readonly initialName: string;
  readonly isPending: boolean;
  readonly onSubmit: (nextName: string) => void;
  readonly onCancel: () => void;
}

function RenameForm({ initialName, isPending, onSubmit, onCancel }: RenameFormProperties) {
  const [draftName, setDraftName] = useState(initialName);
  const handleChange = useCallback((event: ChangeEvent<HTMLInputElement>) => setDraftName(event.target.value), []);
  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const trimmed = draftName.trim();
      if (trimmed.length > 0) onSubmit(trimmed);
    },
    [draftName, onSubmit],
  );

  return (
    <form onSubmit={handleSubmit} className="flex items-center gap-2">
      <Input aria-label={`Đổi tên ${initialName}`} value={draftName} onChange={handleChange} className="h-8 max-w-xs" />
      <Button type="submit" size="sm" disabled={isPending}>
        Lưu
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        Hủy
      </Button>
    </form>
  );
}

type ValidSavedScreen = SavedScreen & {
  readonly query: ScreenQuery;
  readonly invalidReason: null;
};

function isValidSavedScreen(screen: SavedScreen): screen is ValidSavedScreen {
  return screen.query !== null && screen.invalidReason === null;
}

interface InvalidSavedScreenItemProperties {
  readonly id: string;
  readonly name: string;
  readonly isPending: boolean;
  readonly onDelete: (id: string) => void;
}

function InvalidSavedScreenItem({ id, name, isPending, onDelete }: InvalidSavedScreenItemProperties) {
  const handleDelete = useCallback(() => onDelete(id), [id, onDelete]);

  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-muted-foreground">{name}</span>
        <span className="text-xs text-destructive">Bộ lọc không còn hợp lệ</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button type="button" variant="ghost" size="sm" aria-label={`Xóa ${name}`} disabled={isPending} onClick={handleDelete}>
          Xóa
        </Button>
      </div>
    </li>
  );
}

interface SavedScreenItemProperties {
  readonly screen: ValidSavedScreen;
  readonly isPending: boolean;
  readonly onLoad: (query: ScreenQuery) => void;
  readonly onRename: (screen: ValidSavedScreen, nextName: string) => void;
  readonly onToggleNotify: (screen: ValidSavedScreen) => void;
  readonly onDelete: (id: string) => void;
}

function SavedScreenItem({ screen, isPending, onLoad, onRename, onToggleNotify, onDelete }: SavedScreenItemProperties) {
  const [editing, setEditing] = useState(false);
  const handleLoad = useCallback(() => onLoad(screen.query), [onLoad, screen.query]);
  const handleToggle = useCallback(() => onToggleNotify(screen), [onToggleNotify, screen]);
  const handleDelete = useCallback(() => onDelete(screen.id), [onDelete, screen.id]);
  const handleStartEdit = useCallback(() => setEditing(true), []);
  const handleCancelEdit = useCallback(() => setEditing(false), []);
  const handleSubmitRename = useCallback(
    (nextName: string) => {
      onRename(screen, nextName);
      setEditing(false);
    },
    [onRename, screen],
  );

  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1">
        {editing ? (
          <RenameForm initialName={screen.name} isPending={isPending} onSubmit={handleSubmitRename} onCancel={handleCancelEdit} />
        ) : (
          <button type="button" onClick={handleLoad} className="truncate text-left text-sm font-medium hover:underline">
            {screen.name}
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground">
          <input type="checkbox" aria-label={`Theo dõi thay đổi ${screen.name}`} checked={screen.notifyOnChange} disabled={isPending} onChange={handleToggle} />
          <span>Theo dõi thay đổi</span>
        </label>
        {!editing && (
          <Button type="button" variant="ghost" size="sm" aria-label={`Đổi tên ${screen.name}`} disabled={isPending} onClick={handleStartEdit}>
            Đổi tên
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" aria-label={`Xóa ${screen.name}`} disabled={isPending} onClick={handleDelete}>
          Xóa
        </Button>
      </div>
    </li>
  );
}

interface SaveScreenFormProperties {
  readonly isPending: boolean;
  readonly onSave: (name: string, notifyOnChange: boolean, onReset: () => void) => void;
}

function SaveScreenForm({ isPending, onSave }: SaveScreenFormProperties) {
  const [name, setName] = useState("");
  const [notifyOnChange, setNotifyOnChange] = useState(false);
  const handleNameChange = useCallback((event: ChangeEvent<HTMLInputElement>) => setName(event.target.value), []);
  const handleNotifyChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => setNotifyOnChange(event.target.checked),
    [],
  );
  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      onSave(name, notifyOnChange, () => {
        setName("");
        setNotifyOnChange(false);
      });
    },
    [name, notifyOnChange, onSave],
  );

  return (
    <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
      <Input aria-label="Tên bộ lọc" placeholder="Nhập tên bộ lọc..." value={name} onChange={handleNameChange} className="max-w-xs" />
      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
        <input type="checkbox" checked={notifyOnChange} onChange={handleNotifyChange} />
        <span>Theo dõi thay đổi</span>
      </label>
      <Button type="submit" size="sm" disabled={isPending}>
        Lưu bộ lọc
      </Button>
    </form>
  );
}

function useSavedScreensController(currentQuery: ScreenQuery) {
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const savedQuery = useSavedScreens(true);
  const { createMutation, updateMutation, deleteMutation } = useSavedScreenMutations();
  const isPending = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending;

  const handleSave = useCallback(
    (rawName: string, notifyOnChange: boolean, onReset: () => void) => {
      const trimmed = rawName.trim();
      if (trimmed.length === 0) {
        setErrorMessage("Vui lòng nhập tên bộ lọc.");
        return;
      }
      setErrorMessage(null);
      createMutation.mutate(
        { name: trimmed, query: currentQuery, notifyOnChange },
        { onSuccess: onReset, onError: (error) => setErrorMessage(messageForError(error)) },
      );
    },
    [createMutation, currentQuery],
  );

  const handleRename = useCallback(
    (screen: ValidSavedScreen, nextName: string) => {
      setErrorMessage(null);
      updateMutation.mutate(
        { id: screen.id, write: { name: nextName, query: screen.query, notifyOnChange: screen.notifyOnChange } },
        { onError: (error) => setErrorMessage(messageForError(error)) },
      );
    },
    [updateMutation],
  );

  const handleToggleNotify = useCallback(
    (screen: ValidSavedScreen) => {
      setErrorMessage(null);
      updateMutation.mutate(
        { id: screen.id, write: { name: screen.name, query: screen.query, notifyOnChange: !screen.notifyOnChange } },
        { onError: (error) => setErrorMessage(messageForError(error)) },
      );
    },
    [updateMutation],
  );

  const handleDelete = useCallback(
    (id: string) => {
      setErrorMessage(null);
      deleteMutation.mutate(id, { onError: (error) => setErrorMessage(messageForError(error)) });
    },
    [deleteMutation],
  );

  return { savedQuery, isPending, errorMessage, handleSave, handleRename, handleToggleNotify, handleDelete };
}

export function SavedScreensPanel({ currentQuery, onLoadQuery }: SavedScreensPanelProperties) {
  const controller = useSavedScreensController(currentQuery);
  const screens = controller.savedQuery.data ?? [];

  return (
    <section aria-label="Bộ lọc đã lưu" className="panel space-y-3 p-4">
      <h2 className="text-sm font-semibold">Bộ lọc đã lưu</h2>
      <SaveScreenForm isPending={controller.isPending} onSave={controller.handleSave} />
      {controller.errorMessage !== null && (
        <p role="alert" className="text-sm text-destructive">{controller.errorMessage}</p>
      )}
      {controller.savedQuery.isError && (
        <p role="alert" className="text-sm text-destructive">{messageForError(controller.savedQuery.error)}</p>
      )}
      {screens.length === 0 ? (
        <p className="text-xs text-muted-foreground">Bạn chưa lưu bộ lọc nào.</p>
      ) : (
        <ul className="divide-y">
          {screens.map((item) =>
            isValidSavedScreen(item) ? (
              <SavedScreenItem
                key={item.id}
                screen={item}
                isPending={controller.isPending}
                onLoad={onLoadQuery}
                onRename={controller.handleRename}
                onToggleNotify={controller.handleToggleNotify}
                onDelete={controller.handleDelete}
              />
            ) : (
              <InvalidSavedScreenItem
                key={item.id}
                id={item.id}
                name={item.name}
                isPending={controller.isPending}
                onDelete={controller.handleDelete}
              />
            ),
          )}
        </ul>
      )}
    </section>
  );
}
