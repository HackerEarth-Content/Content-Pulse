import { useState } from "react";
import { api } from "../api";
import { Async, Button, Card, Field, Form, PageHeader, SectionHeading, useConfirm } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { useMutation } from "../hooks/useMutation";
import type { TaxonomyTag } from "../types";
import { BackLink, useRole } from "./toolsCommon";

const KEY = "utils/taxonomy";

/** Utils > Skill taxonomy — the master (category, tag) list the MCQ
 * Reviewer's tag-coverage check reads live. Everyone can read it; only
 * admins change it (the server enforces the same). */
export function TaxonomyManager() {
  const groups = useApi(() => api.taxonomy(), [], { key: KEY });
  const isAdmin = useRole() === "admin";
  const [confirm, confirmEl] = useConfirm();

  const remove = useMutation((t: TaxonomyTag) => api.removeTaxonomyTag(t.id), {
    invalidates: [KEY],
    successToast: (_r, t) => `Removed "${t.tag}".`,
  });

  async function askRemove(t: TaxonomyTag) {
    if (await confirm({ title: `Remove "${t.tag}"?`, message: `It leaves ${t.category}. The next MCQ review stops accepting it.`, confirmLabel: "Remove", danger: true }))
      void remove.run(t);
  }

  return (
    <>
      <PageHeader
        eyebrow={<BackLink to="/utils">Utils</BackLink>}
        title="Skill taxonomy"
        lead="The tags the MCQ Reviewer checks each question's skill/topic tags against. Changes apply to the very next review."
      />

      {isAdmin ? <AddTag categories={(groups.data ?? []).map((g) => g.category)} /> : null}

      <SectionHeading title="Tags by category" />
      <Async {...groups} empty={{ title: "No taxonomy tags yet", hint: isAdmin ? "Add the first one above." : undefined }}>
        {(items) => (
          <div className="tools-stack">
            {items.map((g) => (
              <Card key={g.category} title={g.category} sub={`${g.tags.length} tag${g.tags.length === 1 ? "" : "s"}`}>
                <ul className="tools-tags">
                  {g.tags.map((t) => (
                    <li key={t.id} className="tools-tag">
                      {t.tag}
                      {isAdmin ? (
                        <Button
                          variant="quiet"
                          size="sm"
                          icon="close"
                          aria-label={`Remove ${t.tag}`}
                          disabled={remove.pending}
                          onClick={() => void askRemove(t)}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )}
      </Async>
      {confirmEl}
    </>
  );
}

function AddTag({ categories }: { categories: string[] }) {
  const [category, setCategory] = useState("");
  const [tag, setTag] = useState("");
  const add = useMutation((c: string, t: string) => api.addTaxonomyTag(c, t), {
    invalidates: [KEY],
    errorToast: false,
    successToast: (r) => `Added "${r.tag}" to ${r.category}.`,
    onSuccess: () => setTag(""),
  });
  const err = add.error;
  const tagError = err?.status === 409 ? "That tag is already in this category." : err?.fields.tag ?? null;
  const categoryError = err?.fields.category ?? null;
  const formError = err && !tagError && !categoryError ? err.message : null;

  return (
    <>
      <SectionHeading title="Add a tag" />
      <Card sub="Pick an existing category to keep groups together, or type a new one.">
        <Form
          className="tools-form-row"
          onSubmit={() => {
            if (category.trim() && tag.trim()) void add.run(category.trim(), tag.trim());
          }}
        >
          <Field
            label="Category"
            list="taxonomy-categories"
            placeholder="Programming Languages"
            value={category}
            error={categoryError}
            onChange={(e) => {
              setCategory(e.target.value);
              add.reset();
            }}
            required
          />
          <datalist id="taxonomy-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <Field
            label="Tag"
            placeholder="Rust"
            value={tag}
            error={tagError ?? formError}
            onChange={(e) => {
              setTag(e.target.value);
              add.reset();
            }}
            required
          />
          <Button type="submit" variant="primary" icon="plus" loading={add.pending} disabled={!category.trim() || !tag.trim()}>
            Add tag
          </Button>
        </Form>
      </Card>
    </>
  );
}
