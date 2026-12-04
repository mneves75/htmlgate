import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import type { ShareVisibility } from "../../share-visibility";
import { fetchUiShareSettings, saveUiShareSettings, UiApiError, type ShareSettingsPatch } from "../api";
import { UI_STRINGS } from "../i18n";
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
  const dict = UI_STRINGS[lang].settings;
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: ["share-settings", initial.slug],
    queryFn: () => fetchUiShareSettings(initial.slug),
    initialData: () => ({ ...initial, tags: cloneTagMap(initial.tags) }),
    structuralSharing: false,
    staleTime: 30_000,
  });

  const saved = settingsQuery.data;
  const [visibility, setVisibility] = useState<ShareVisibility>(saved.visibility);
  const [emails, setEmails] = useState<string[]>(saved.emails);
  const [emailDraft, setEmailDraft] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [tags, setTags] = useState<Record<string, string>>(() => cloneTagMap(saved.tags));
  const [tagDraft, setTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(initialNote === "conflict");
  const [banner, setBanner] = useState<{ kind: "status" | "error"; text: string } | null>(() => {
    if (!initialNote) return null;
    if (initialNote === "saved") return { kind: "status", text: dict.saved };
    if (initialNote === "stale") return { kind: "error", text: dict.staleError };
    if (initialNote === "conflict") return { kind: "error", text: dict.conflictError };
    return { kind: "error", text: dict.saveError };
  });

  // Track which fields the Author has edited locally so a background refetch never overwrites dirty drafts.
  const [dirtyFields, setDirtyFields] = useState<{ visibility: boolean; emails: boolean; tags: boolean }>({
    visibility: false,
    emails: false,
    tags: false,
  });

  useEffect(() => {
    if (!dirtyFields.visibility) setVisibility(saved.visibility);
    if (!dirtyFields.emails && emailDraft.trim() === "") setEmails(saved.emails);
    if (!dirtyFields.tags && tagDraft.trim() === "") setTags(cloneTagMap(saved.tags));
  }, [saved.revision, saved.visibility, saved.emails, saved.tags, dirtyFields.visibility, dirtyFields.emails, dirtyFields.tags, emailDraft, tagDraft]);

  const dirty =
    visibility !== saved.visibility ||
    !sameEmails(emails, saved.emails) ||
    !sameTags(tags, saved.tags) ||
    emailDraft.trim() !== "" ||
    tagDraft.trim() !== "";

  const mutation = useMutation({
    mutationFn: (payload: ShareSettingsPatch) => saveUiShareSettings(initial.slug, payload),
    onSuccess: (next) => {
      const nextTags = cloneTagMap(next.tags);
      queryClient.setQueryData<UiShareSettingsData>(["share-settings", initial.slug], (prev) =>
        prev
          ? { ...prev, visibility: next.visibility, emails: next.emails, tags: nextTags, revision: next.revision }
          : { ...initial, visibility: next.visibility, emails: next.emails, tags: nextTags, revision: next.revision },
      );
      void queryClient.invalidateQueries({ queryKey: ["ui-shares"] });
      setVisibility(next.visibility);
      setEmails(next.emails);
      setTags(nextTags);
      setDirtyFields({ visibility: false, emails: false, tags: false });
      setConflict(false);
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
        if (err.status === 409 || err.code === "conflict") {
          setConflict(true);
          setBanner({ kind: "error", text: dict.conflictError });
          return;
        }
      }
      setBanner({ kind: "error", text: dict.saveError });
    },
  });

  const handleReloadLatest = async () => {
    const res = await settingsQuery.refetch();
    if (res.data) {
      setVisibility(res.data.visibility);
      setEmails(res.data.emails);
      setTags(cloneTagMap(res.data.tags));
      setEmailDraft("");
      setTagDraft("");
      setEmailError(null);
      setTagError(null);
      setDirtyFields({ visibility: false, emails: false, tags: false });
      setConflict(false);
      setBanner(null);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (mutation.isPending) return;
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

    // Send only fields that actually changed so a tag-only save can never overwrite a concurrent access change.
    const patch: ShareSettingsPatch = {};
    const visibilityChanged = visibility !== saved.visibility;
    const emailsChanged = !sameEmails(nextEmails, saved.emails);
    const tagsChanged = !sameTags(nextTags, saved.tags);
    if (visibilityChanged) patch.visibility = visibility;
    if (emailsChanged) patch.emails = nextEmails;
    if (tagsChanged) patch.tags = nextTags;
    if (!visibilityChanged && !emailsChanged && !tagsChanged) {
      setBanner({ kind: "status", text: dict.saved });
      return;
    }
    if (visibilityChanged || emailsChanged) {
      patch.expectedRevision = saved.revision;
    }

    mutation.mutate(patch);
  };

  return (
    <form className="panel hg-settings-form" onSubmit={handleSubmit} noValidate>
      {banner ? (
        <div
          className={`notice${banner.kind === "error" ? " err" : " hg-notice-ok"}`}
          role={banner.kind === "error" ? "alert" : "status"}
        >
          <p>{banner.text}</p>
          {conflict ? (
            <Button type="button" className="hg-btn-secondary" onClick={() => void handleReloadLatest()}>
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
          disabled={mutation.isPending}
          value={visibility}
          onValueChange={(value) => {
            if (value === "private" || value === "restricted" || value === "gated" || value === "public") {
              setVisibility(value);
              setDirtyFields((prev) => ({ ...prev, visibility: value !== saved.visibility }));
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
            setDirtyFields((prev) => ({ ...prev, emails: !sameEmails(next, saved.emails) }));
            setBanner(null);
          }}
          draft={emailDraft}
          onDraftChange={setEmailDraft}
          error={emailError}
          onErrorChange={setEmailError}
          visibility={visibility}
          dict={dict}
          disabled={mutation.isPending}
        />
      </div>

      <div className="hg-section-block">
        <TagInput
          tags={tags}
          onChange={(next) => {
            setTags(next);
            setDirtyFields((prev) => ({ ...prev, tags: !sameTags(next, saved.tags) }));
            setBanner(null);
          }}
          draft={tagDraft}
          onDraftChange={setTagDraft}
          error={tagError}
          onErrorChange={setTagError}
          suggestedTags={saved.suggestedTags}
          dict={dict}
          disabled={mutation.isPending}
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
