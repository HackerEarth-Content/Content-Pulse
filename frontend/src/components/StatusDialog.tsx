import { useState } from "react";
import { DateField } from "./DateField";
import { api, errorMessage } from "../api";
import { statusLabel } from "../format";
import type { Item, Status } from "../types";
import { Button, Dialog, Field, Segmented, Select, TextArea, useConfirm, useToast } from "./ui";
import { useApi } from "../hooks/useApi";

/** A ticket earns its way through the workflow — it can't jump straight from
 * Open to Done/Blocked, and once Done it's done for good. Mirrors
 * services.entries.ALLOWED_TRANSITIONS on the backend, which is the version
 * that actually gets enforced; this one just keeps the UI from offering a
 * move the server would reject anyway. */
const ALLOWED_NEXT: Record<Status, Status[]> = {
  open: ["in_progress"],
  in_progress: ["blocked", "closed"],
  blocked: ["in_progress"],
  closed: [],
};

/** Moving a task through its workflow, with a mandatory note about *why*.
 *
 * Optimistic: Save closes the dialog at once and reports the new row through
 * `onChange(item, false)`; the server's copy follows as `onChange(item, true)`.
 * If the save fails the original comes back as `onChange(original, true)` and
 * a toast offers Retry — nobody waits on a round trip to keep working.
 * `onChange(null, true)` means the ticket was deleted. */
export function StatusDialog({
  item,
  onClose,
  onChange,
  canDelete = false,
}: {
  item: Item;
  onClose: () => void;
  onChange: (item: Item | null, settled: boolean) => void;
  canDelete?: boolean;
}) {
  const toast = useToast();
  const [confirm, confirmEl] = useConfirm();
  const taskTypes = useApi(() => api.taskTypes(), [], { key: "task-types", staleMs: 5 * 60_000 });
  const [taskTypeId, setTaskTypeId] = useState(String(item.task_type_id));
  const [status, setStatus] = useState<Status>(item.status);
  const [summary, setSummary] = useState(item.notes ?? "");
  const [comment, setComment] = useState("");
  // Blank when the ticket has no due date: a default of "today" used to be
  // sent on every save, quietly giving undated tickets a deadline (F4).
  const [dueAt, setDueAt] = useState(item.due_at ?? "");
  const [effort, setEffort] = useState(item.effort_minutes?.toString() ?? "");

  const statusChanged = status !== item.status;
  const nextOptions = [item.status, ...ALLOWED_NEXT[item.status]];
  const commentMissing = statusChanged && !comment.trim();
  // Leaving in-progress is where time was actually spent — require it here.
  const effortMissing = item.status === "in_progress" && statusChanged && effort === "";
  const dueChanged = dueAt !== (item.due_at ?? "");

  const nothingChanged =
    !statusChanged &&
    taskTypeId === String(item.task_type_id) &&
    summary === (item.notes ?? "") &&
    !dueChanged &&
    effort === (item.effort_minutes?.toString() ?? "");
  const dirty = !nothingChanged || comment.trim() !== "";

  function save() {
    const body = {
      status,
      task_type_id: Number(taskTypeId),
      notes: summary.trim() || null,
      comment: comment.trim() || null,
      ...(dueChanged ? { due_at: dueAt || null } : {}),
      effort_minutes: effort === "" ? null : Number(effort),
    };
    const taskType = taskTypes.data?.find((t) => t.id === body.task_type_id)?.name ?? item.task_type;
    const optimistic: Item = {
      ...item,
      status,
      task_type_id: body.task_type_id,
      task_type: taskType,
      notes: body.notes,
      due_at: dueChanged ? dueAt || null : item.due_at,
      effort_minutes: body.effort_minutes,
      // A linked ticket is about to be moved in Jira too.
      jira_state: item.jira_issue_key ? "pending" : item.jira_state,
    };
    onChange(optimistic, false);
    onClose();
    const send = () =>
      api.patchItem(item.id, body).then(
        (saved) => {
          onChange(saved, true);
          if (statusChanged) toast.success(`Moved to ${statusLabel(status)}`);
        },
        (e) => {
          onChange(item, true);
          toast.error(`Couldn't save ${item.task_type}: ${errorMessage(e)}`, {
            retry: () => {
              onChange(optimistic, false);
              void send();
            },
          });
        }
      );
    void send();
  }

  async function remove() {
    const ok = await confirm({
      title: "Delete this ticket?",
      message: item.jira_issue_key
        ? `This also cancels ${item.jira_issue_key} in Jira. It can't be undone.`
        : "This can't be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    onChange(null, false);
    onClose();
    api.deleteItem(item.id).then(
      () => {
        onChange(null, true);
        toast.success("Ticket deleted");
      },
      (e) => {
        onChange(item, true);
        toast.error(`Couldn't delete: ${errorMessage(e)}`);
      }
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dirty={dirty}
      title={item.task_type}
      footer={
        <>
          <span className="muted">
            {item.jira_issue_key ? `Syncs ${item.jira_issue_key}` : "Not linked to Jira"}
          </span>
          <span className="topbar-spacer" />
          {canDelete ? (
            <Button variant="secondary" danger onClick={remove}>Delete</Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form="status-dialog-form"
            disabled={nothingChanged || commentMissing || effortMissing}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id="status-dialog-form"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!(nothingChanged || commentMissing || effortMissing)) save();
        }}
      >
        <p className="muted">
          {item.customer ? `${item.customer} · ` : ""}currently {statusLabel(item.status)}
        </p>

        <Select label="Task type" value={taskTypeId} onChange={(e) => setTaskTypeId(e.target.value)}>
          {(taskTypes.data ?? []).map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </Select>

        {nextOptions.length > 1 ? (
          <div>
            <span className="label">Move to</span>
            <Segmented
              label="Move to"
              items={nextOptions.map((s) => ({ value: s, label: statusLabel(s) }))}
              value={status}
              onChange={setStatus}
            />
          </div>
        ) : (
          <p className="hint">Done is final — this can't move any further.</p>
        )}

        <div>
          <label className="label" htmlFor="dlg-due">Due date</label>
          <DateField id="dlg-due" label="due date" value={dueAt} onChange={setDueAt} />
        </div>

        <Field
          label={`Effort (min) — total for this task, not an addition${item.status === "in_progress" ? " *" : ""}`}
          type="number"
          min={0}
          step={5}
          value={effort}
          onChange={(e) => setEffort(e.target.value)}
          error={effortMissing ? "Log the effort spent before moving this off In progress." : undefined}
        />

        <TextArea
          label="Summary"
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="Shown on the dashboard, and synced to Jira"
        />

        {nextOptions.length > 1 ? (
          <TextArea
            label={`Comment${statusChanged ? " *" : ""}`}
            rows={2}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="What happened, or why it's moving — posted to Jira as a comment"
            error={commentMissing ? "A comment is required when moving status." : undefined}
          />
        ) : null}
      </form>
      {confirmEl}
    </Dialog>
  );
}
