import type { ClipboardEvent, KeyboardEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input, InputGroup } from "@ui-sdk/react/input";
import type { ShareVisibility } from "../../share-visibility";
import type { SettingsDict } from "../settings-i18n";
import { CloseIcon, MailIcon, PlusIcon } from "./Icons";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_EMAILS = 100;

function normalizeEmail(raw: string): string {
  return raw.replace(/^[ \t]+|[ \t]+$/g, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function validEmail(email: string): boolean {
  return email.length > 0 && email.length <= 254 && EMAIL_RE.test(email) && !CONTROL_RE.test(email);
}

export function parseEmailInputDraft(
  raw: string,
  current: string[],
  dict: SettingsDict,
): { next: string[]; remainingDraft: string; error: string | null } {
  const parts = raw
    .split(/[\s,;]+/)
    .map(normalizeEmail)
    .filter(Boolean);
  if (parts.length === 0) return { next: current, remainingDraft: "", error: null };

  const next = [...current];
  const invalid: string[] = [];
  let duplicate: string | null = null;
  let limitHit = false;

  for (const part of parts) {
    if (!validEmail(part)) {
      invalid.push(part);
      continue;
    }
    if (next.includes(part)) {
      duplicate = part;
      continue;
    }
    if (next.length >= MAX_EMAILS) {
      limitHit = true;
      break;
    }
    next.push(part);
  }

  if (limitHit) return { next, remainingDraft: invalid.join(", "), error: dict.emailLimit };
  if (invalid.length > 0) return { next, remainingDraft: invalid.join(", "), error: dict.emailInvalid(invalid[0]!) };
  if (duplicate && parts.length === 1) return { next, remainingDraft: "", error: dict.emailDuplicate(duplicate) };
  return { next, remainingDraft: "", error: null };
}

interface EmailInputProps {
  emails: string[];
  onChange: (next: string[]) => void;
  draft: string;
  onDraftChange: (next: string) => void;
  error: string | null;
  onErrorChange: (next: string | null) => void;
  visibility: ShareVisibility;
  dict: SettingsDict;
  disabled?: boolean;
}

export function EmailInput({
  emails,
  onChange,
  draft,
  onDraftChange,
  error,
  onErrorChange,
  visibility,
  dict,
  disabled = false,
}: EmailInputProps) {
  const commitTokens = (raw: string) => {
    const res = parseEmailInputDraft(raw, emails, dict);
    if (res.next.length !== emails.length) onChange(res.next);
    onDraftChange(res.remainingDraft);
    onErrorChange(res.error);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === " " && draft.includes("@"))) {
      e.preventDefault();
      commitTokens(draft);
    } else if (e.key === "Backspace" && draft === "" && emails.length > 0) {
      onChange(emails.slice(0, -1));
      onErrorChange(null);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (/[\s,;\n]/.test(pasted)) {
      e.preventDefault();
      commitTokens(draft ? `${draft} ${pasted}` : pasted);
    }
  };

  const hint =
    visibility === "restricted"
      ? dict.emailsHintActive
      : visibility === "private"
        ? dict.emailsHintRetained
        : visibility === "public"
          ? dict.emailsHintCleared
          : dict.emailsHintIgnored;

  return (
    <Field className="hg-field" invalid={error ? true : undefined}>
      <div className="hg-field-head">
        <FieldLabel className="hg-field-label">{dict.emailsLabel}</FieldLabel>
        <div className="hg-field-meta">
          <span className="hg-counter">{dict.emailCount(emails.length)}</span>
          {emails.length > 0 ? (
            <Button
              type="button"
              className="hg-text-btn"
              disabled={disabled}
              onClick={() => {
                onChange([]);
                onErrorChange(null);
              }}
            >
              {dict.clearEmails}
            </Button>
          ) : null}
        </div>
      </div>

      <FieldDescription className="hg-field-desc">{hint}</FieldDescription>

      <div className="hg-email-row">
        <InputGroup className="hg-input-group">
          <span className="hg-input-lead" aria-hidden="true">
            <MailIcon />
          </span>
          <Input
            id="settings-emails-input"
            type="email"
            disabled={disabled}
            value={draft}
            placeholder={dict.emailsPlaceholder}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="done"
            onValueChange={(value) => {
              onDraftChange(value);
              if (error) onErrorChange(null);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={() => {
              if (draft.trim()) commitTokens(draft);
            }}
          />
        </InputGroup>
        <Button
          type="button"
          className="hg-btn-secondary"
          disabled={disabled}
          onClick={() => commitTokens(draft)}
        >
          <PlusIcon />
          {dict.addEmail}
        </Button>
      </div>

      {error ? (
        <FieldError match className="hg-field-error">
          {error}
        </FieldError>
      ) : null}

      {emails.length > 0 ? (
        <ul className="hg-chip-list" aria-label={dict.emailsLabel}>
          {emails.map((email) => (
            <li key={email} className="hg-chip hg-chip-email">
              <span className="hg-chip-text">{email}</span>
              <button
                type="button"
                className="hg-chip-remove"
                disabled={disabled}
                aria-label={dict.removeEmail(email)}
                onClick={() => onChange(emails.filter((item) => item !== email))}
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hg-empty-inline">{dict.emailsEmpty}</p>
      )}
    </Field>
  );
}
