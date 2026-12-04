import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShareSettings, saveUiShareSettings, UiApiError } from "../api";
import { UI_STRINGS } from "../i18n";
import type { UiLanguage, UiShareSettingsData } from "../types";
import { EmailInput, parseEmailInputDraft } from "./EmailInput";
import { parseTagInputDraft, TagInput } from "./TagInput";

const MODES: ShareVisibility[] = ["private", "restricted", "gated", "public"];

function sameEmails(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameTags(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((k, i) => k === bk[i] && a[k] === b[k]);
}

interface ShareSettingsAppProps {
  lang: UiLanguage;
  initial: UiShareSettingsData;
  initialNote?: "saved" | "invalid" | "large" | "stale";
}

export function ShareSettingsApp({ lang, initial, initialNote }: ShareSettingsAppProps) {
  const dict = UI_STRINGS[lang].settings;
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: ["share-settings", initial.slug],
    queryFn: () => fetchUiShareSettings(initial.slug),
    initialData: initial,
    staleTime: 30_000,
  });

  const saved = settingsQuery.data;
  const [visibility, setVisibility] = useState<ShareVisibility>(saved.visibility);
  const [emails, setEmails] = useState<string[]>(saved.emails);
  const [emailDraft, setEmailDraft] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [tags, setTags] = useState<Record<string, string>>(saved.tags);
  const [tagDraft, setTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "status" | "error"; text: string } | null>(() => {
    if (!initialNote) return null;
    if (initialNote === "saved") return { kind: "status", text: dict.saved };
    if (initialNote === "stale") return { kind: "error", text: dict.staleError };
    return { kind: "error", text: dict.saveError };
  });

  useEffect(() => {
    setVisibility(saved.visibility);
    setEmails(saved.emails);
    setTags(saved.tags);
  }, [saved.visibility, saved.emails, saved.tags]);

  const dirty =
    visibility !== saved.visibility ||
    !sameEmails(emails, saved.emails) ||
    !sameTags(tags, saved.tags) ||
    emailDraft.trim() !== "" ||
    tagDraft.trim() !== "";

  const mutation = useMutation({
    mutationFn: (payload: { visibility: ShareVisibility; emails: string[]; tags: Record<string, string> }) =>
      saveUiShareSettings(initial.slug, payload),
    onSuccess: (next) => {
      queryClient.setQueryData<UiShareSettingsData>(["share-settings", initial.slug], (prev) =>
        prev
          ? { ...prev, visibility: next.visibility, emails: next.emails, tags: next.tags }
          : { ...initial, visibility: next.visibility, emails: next.emails, tags: next.tags },
      );
      void queryClient.invalidateQueries({ queryKey: ["ui-shares"] });
      setVisibility(next.visibility);
      setEmails(next.emails);
      setTags(next.tags);
      setBanner({ kind: "status", text: dict.saved });
    },
    onError: (err) => {
      if (err instanceof UiApiError) {
        if (err.code === "session_expired") {
          setBanner({ kind: "error", text: dict.sessionExpired });
          return;
        }
        if (err.code === "stale_sign_in") {
          setBanner({ kind: "error", text: dict.staleError });
          return;
        }
      }
      setBanner({ kind: "error", text: dict.saveError });
    },
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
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

    mutation.mutate({ visibility, emails: nextEmails, tags: nextTags });
  };

  return (
    <form className="panel hg-settings-form" onSubmit={handleSubmit} noValidate>
      {banner ? (
        <div
          className={`notice${banner.kind === "error" ? " err" : " hg-notice-ok"}`}
          role={banner.kind === "error" ? "alert" : "status"}
        >
          <p>{banner.text}</p>
        </div>
      ) : null}

      <Field className="hg-field">
        <FieldLabel className="hg-field-label">{dict.accessLegend}</FieldLabel>
        <RadioGroup
          name="visibility"
          className="hg-mode-grid"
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
          suggestedTags={saved.suggestedTags}
          dict={dict}
        />
      </div>

      <div className="hg-settings-actions">
        <Button
          type="submit"
          className="button hg-save-btn"
          disabled={mutation.isPending}
          pendingAnnouncement={dict.saving}
        >
          {mutation.isPending ? dict.saving : dict.save}
        </Button>
        {dirty && !mutation.isPending ? (
          <span className="hg-dirty-indicator" role="status">
            {dict.unsavedChanges}
          </span>
        ) : null}
      </div>
    </form>
  );
}
