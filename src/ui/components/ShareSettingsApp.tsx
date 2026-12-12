import { useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShareSettings, saveUiShareSettings, UiApiError, type ShareSettingsPatch } from "../api";
import { SETTINGS_STRINGS } from "../settings-i18n";
import type { UiLanguage, UiShareSettingsData } from "../types";
import { EmailInput, parseEmailInputDraft } from "./EmailInput";
import { cloneTagMap, parseTagInputDraft, TagInput } from "./TagInput";

const MODES: ShareVisibility[] = ["private", "restricted", "gated", "public"];

function sameEmails(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameTags(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((k, i) => k === bk[i] && Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]);
}

interface ShareSettingsAppProps {
  lang: UiLanguage;
  initial: UiShareSettingsData;
  initialNote?: "saved" | "invalid" | "large" | "stale" | "conflict";
}

export function ShareSettingsApp({ lang, initial, initialNote }: ShareSettingsAppProps) {
  const dict = SETTINGS_STRINGS[lang];

  // The page renders the saved settings; they are read again only when the Author asks for the latest.
  const [suggestedTags, setSuggestedTags] = useState(initial.suggestedTags);
  // Snapshot the exact revision and values the Author is editing; base moves only on a save or on
  // "Reload latest", never underneath an edit.
  const [base, setBase] = useState<{
    visibility: ShareVisibility;
    emails: string[];
    tags: Record<string, string>;
    revision: string;
  }>(() => ({
    visibility: initial.visibility,
    emails: initial.emails,
    tags: cloneTagMap(initial.tags),
    revision: initial.revision,
  }));
  const [visibility, setVisibility] = useState<ShareVisibility>(initial.visibility);
  const [emails, setEmails] = useState<string[]>(initial.emails);
  const [emailDraft, setEmailDraft] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [tags, setTags] = useState<Record<string, string>>(() => cloneTagMap(initial.tags));
  const [tagDraft, setTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(initialNote === "conflict");
  const [phase, setPhase] = useState<"idle" | "saving" | "reloading">("idle");
  const [banner, setBanner] = useState<{ kind: "status" | "error"; text: string } | null>(() => {
    if (!initialNote) return null;
    if (initialNote === "saved") return { kind: "status", text: dict.saved };
    if (initialNote === "stale") return { kind: "error", text: dict.staleError };
    if (initialNote === "conflict") return { kind: "error", text: dict.conflictError };
    return { kind: "error", text: dict.saveError };
  });

  const dirty =
    visibility !== base.visibility ||
    !sameEmails(emails, base.emails) ||
    !sameTags(tags, base.tags) ||
    emailDraft.trim() !== "" ||
    tagDraft.trim() !== "";

  const save = async (payload: ShareSettingsPatch) => {
    setPhase("saving");
    try {
      const next = await saveUiShareSettings(initial.slug, payload);
      const nextTags = cloneTagMap(next.tags);
      setBase({ visibility: next.visibility, emails: next.emails, tags: nextTags, revision: next.revision });
      setVisibility(next.visibility);
      setEmails(next.emails);
      setTags(nextTags);
      setConflict(false);
      setBanner({ kind: "status", text: dict.saved });
    } catch (err) {
      if (err instanceof UiApiError) {
        if (err.code === "session_expired") {
          setBanner({ kind: "error", text: dict.sessionExpired });
          return;
        }
        if (err.code === "stale_sign_in") {
          setBanner({ kind: "error", text: dict.staleError });
          return;
        }
        if (err.status === 409 || err.code === "conflict") {
          setConflict(true);
          setBanner({ kind: "error", text: dict.conflictError });
          return;
        }
      }
      setBanner({ kind: "error", text: dict.saveError });
    } finally {
      setPhase("idle");
    }
  };

  const busy = phase !== "idle";

  const handleReloadLatest = async () => {
    if (busy) return;
    setPhase("reloading");
    try {
      const latest = await fetchUiShareSettings(initial.slug);
      const nextTags = cloneTagMap(latest.tags);
      setSuggestedTags(latest.suggestedTags);
      setBase({ visibility: latest.visibility, emails: latest.emails, tags: nextTags, revision: latest.revision });
      setVisibility(latest.visibility);
      setEmails(latest.emails);
      setTags(nextTags);
      setEmailDraft("");
      setTagDraft("");
      setEmailError(null);
      setTagError(null);
      setConflict(false);
      setBanner(null);
    } catch {
      setBanner({ kind: "error", text: dict.saveError });
    } finally {
      setPhase("idle");
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setBanner(null);

    let nextEmails = emails;
    if (emailDraft.trim()) {
      const parsedEmail = parseEmailInputDraft(emailDraft, emails, dict);
      nextEmails = parsedEmail.next;
      setEmails(parsedEmail.next);
      setEmailDraft(parsedEmail.remainingDraft);
      setEmailError(parsedEmail.error);
      if (parsedEmail.error) return;
    }

    let nextTags = tags;
    if (tagDraft.trim()) {
      const parsedTag = parseTagInputDraft(tagDraft, tags, dict);
      if (!parsedTag.ok) {
        setTagError(parsedTag.error);
        return;
      }
      nextTags = parsedTag.next;
      setTags(parsedTag.next);
      setTagDraft("");
      setTagError(null);
    }

    // Send only fields that actually changed vs the snapshot the Author edited, binding access changes to base.revision.
    const patch: ShareSettingsPatch = {};
    const visibilityChanged = visibility !== base.visibility;
    const emailsChanged = !sameEmails(nextEmails, base.emails);
    const tagsChanged = !sameTags(nextTags, base.tags);
    if (visibilityChanged) patch.visibility = visibility;
    if (emailsChanged) patch.emails = nextEmails;
    if (tagsChanged) patch.tags = nextTags;
    if (!visibilityChanged && !emailsChanged && !tagsChanged) {
      setBanner({ kind: "status", text: dict.saved });
      return;
    }
    if (visibilityChanged || emailsChanged) {
      patch.expectedRevision = base.revision;
    }

    void save(patch);
  };

  return (
    <form className="panel hg-settings-form" onSubmit={handleSubmit} noValidate>
      {banner?.kind === "error" ? (
        <div
          className="notice err"
          role="alert"
        >
          <p>{banner.text}</p>
          {conflict ? (
            <Button
              type="button"
              className="hg-btn-secondary"
              disabled={busy}
              onClick={() => void handleReloadLatest()}
            >
              {dict.reloadLatest}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Field className="hg-field">
        <FieldLabel className="hg-field-label">{dict.accessLegend}</FieldLabel>
        <RadioGroup
          name="visibility"
          className="hg-mode-grid"
          disabled={busy}
          value={visibility}
          onValueChange={(value) => {
            if (value === "private" || value === "restricted" || value === "gated" || value === "public") {
              setVisibility(value);
              setBanner(null);
            }
          }}
        >
          {MODES.map((mode) => {
            const copy = dict.modes[mode];
            const isPublic = mode === "public";
            return (
              <label key={mode} className={`hg-mode-card${isPublic ? " is-public" : ""}`}>
                <span className="hg-mode-top">
                  <Radio value={mode} className="hg-radio">
                    <RadioIndicator className="hg-radio-dot" />
                  </Radio>
                  <span className={`state state-${isPublic ? "public" : "gated"} hg-mode-badge`}>
                    {copy.title}
                  </span>
                </span>
                <span className="hg-mode-desc">{copy.desc}</span>
              </label>
            );
          })}
        </RadioGroup>
      </Field>

      <div className={`hg-section-block${visibility === "restricted" ? " is-emphasized" : ""}`}>
        <EmailInput
          emails={emails}
          onChange={(next) => {
            setEmails(next);
            setBanner(null);
          }}
          draft={emailDraft}
          onDraftChange={setEmailDraft}
          error={emailError}
          onErrorChange={setEmailError}
          visibility={visibility}
          dict={dict}
          disabled={busy}
        />
      </div>

      <div className="hg-section-block">
        <TagInput
          tags={tags}
          onChange={(next) => {
            setTags(next);
            setBanner(null);
          }}
          draft={tagDraft}
          onDraftChange={setTagDraft}
          error={tagError}
          onErrorChange={setTagError}
          suggestedTags={suggestedTags}
          dict={dict}
          disabled={busy}
        />
      </div>

      <div className="hg-settings-actions">
        <Button
          type="submit"
          className="button hg-save-btn"
          disabled={busy}
          pendingAnnouncement={dict.saving}
        >
          {phase === "saving" ? dict.saving : dict.save}
        </Button>
        <span role="status" className={banner?.kind === "status" ? "hg-notice-ok" : "hg-dirty-indicator"}>
          {banner?.kind === "status" ? banner.text : dirty && !busy ? dict.unsavedChanges : ""}
        </span>
      </div>
    </form>
  );
}
