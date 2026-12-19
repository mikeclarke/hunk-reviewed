import { basename } from "node:path";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import type { ExtensionDiffHunk, ExtensionPaneProps } from "hunkdiff/extension";
import type { Entry, Queue } from "./queue";
import { byDirectory, directory, nextHunk } from "./queue";

export interface PaneModel {
  subscribe: (listener: () => void) => () => void;
  version: () => number;
  queue: Queue;
  showAll: boolean;
  canUndo: boolean;
  expanded: Set<string>;
  toggleHunks: (entry: Entry) => void;
  toggle: (entry: Entry, props: ExtensionPaneProps, hunkIndex?: number) => void;
  reveal: (props: ExtensionPaneProps) => void;
  skip: (props: ExtensionPaneProps) => void;
  undo: (props: ExtensionPaneProps) => Promise<void>;
}

function clip(text: string, width: number) {
  const safe = text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "?");
  if (Bun.stringWidth(safe) <= width) return safe;
  const tail: string[] = [];
  let left = width - 1;
  for (const c of [...safe].reverse()) {
    left -= Bun.stringWidth(c);
    if (left < 0) break;
    tail.push(c);
  }
  return "…" + tail.reverse().join("");
}

function FileRow({
  entry,
  model,
  pane,
}: {
  entry: Entry;
  model: PaneModel;
  pane: ExtensionPaneProps;
}) {
  const { theme, actions, selectedFileId, width } = pane;
  const { file, done, count, checked } = entry;
  const selected = file.id === selectedFileId;
  const notes = model.queue.counts.get(file.id) ?? 0;
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const progress =
    checked.length > 1
      ? (model.expanded.has(file.path) ? " ▾" : " ▸") + count + "/" + checked.length
      : "";
  const type = entry.changed
    ? "Δ "
    : entry.added
      ? "+ "
      : file.changeType === "deleted"
        ? "− "
        : file.previousPath
          ? "→ "
          : "";
  const { stats } = file;
  const adds = stats.additions ? " +" + stats.additions : "";
  const dels = stats.deletions ? " -" + stats.deletions : "";
  const badge = notes ? " ✎" + notes : "";
  const nameWidth = width - 7 - type.length - progress.length - badge.length;
  const withStats = nameWidth - adds.length - dels.length;
  const showStats = withStats >= Math.min(14, Bun.stringWidth(name));
  const available = showStats ? withStats : nameWidth;
  const fg = done ? theme.muted : selected ? theme.accent : theme.text;
  return (
    <box
      id={"file-" + file.id}
      style={{
        width: "100%",
        height: 1,
        flexShrink: 0,
        flexDirection: "row",
        backgroundColor: selected ? theme.selectedHunk : theme.panel,
      }}
    >
      <text fg={theme.accent} content={selected ? "▌" : " "} />
      <text
        fg={done ? theme.badgeAdded : theme.muted}
        content={done ? "[✓] " : count ? "[–] " : "[ ] "}
        onMouseDown={(event) => {
          if (event.button === 0) model.toggle(entry, pane);
        }}
      />
      <box
        flexGrow={1}
        height={1}
        flexDirection="row"
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          const index = nextHunk(entry);
          if (index >= 0) actions.selectHunk(file.id, index);
          else actions.selectFile(file.id);
        }}
      >
        {type && (
          <text
            fg={entry.changed ? theme.accent : entry.added ? theme.fileNew : theme.fileModified}
            content={type}
          />
        )}
        <text fg={fg} content={clip(name, Math.max(2, available))} />
        <box flexGrow={1} />
      </box>
      {progress && (
        <text
          fg={done ? theme.muted : theme.accent}
          content={progress}
          onMouseDown={(event) => {
            if (event.button === 0) model.toggleHunks(entry);
          }}
        />
      )}
      {badge && <text fg={theme.noteBorder} content={badge} />}
      {showStats && adds && <text fg={done ? theme.muted : theme.badgeAdded} content={adds} />}
      {showStats && dels && <text fg={done ? theme.muted : theme.badgeRemoved} content={dels} />}
      <text content=" " />
    </box>
  );
}

function HunkRow({
  entry,
  hunk,
  model,
  pane,
}: {
  entry: Entry;
  hunk: ExtensionDiffHunk;
  model: PaneModel;
  pane: ExtensionPaneProps;
}) {
  const { theme, actions, selectedFileId, selectedHunkIndex, width } = pane;
  const { index, oldRange, newRange } = hunk;
  const selected = entry.file.id === selectedFileId && index === selectedHunkIndex;
  const done = entry.checked[index];
  const range = newRange ?? oldRange;
  const number = "#" + (index + 1);
  let label = number;
  if (range) {
    label += (newRange ? "  L" : "  old L") + range[0];
    const end = "–" + range[1];
    if (range[0] !== range[1] && label.length + end.length <= width - 10) label += end;
  }
  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={selected ? theme.selectedHunk : theme.panel}
    >
      <text fg={theme.accent} content={selected ? "  ▌" : "   "} />
      <text
        fg={done ? theme.badgeAdded : theme.muted}
        content={done ? "[✓] " : "[ ] "}
        onMouseDown={(event) => {
          if (event.button === 0) model.toggle(entry, pane, index);
        }}
      />
      <text
        flexGrow={1}
        fg={done ? theme.muted : selected ? theme.accent : theme.text}
        content={label.length <= width - 10 ? label : number}
        onMouseDown={(event) => {
          if (event.button === 0) actions.selectHunk(entry.file.id, index);
        }}
      />
    </box>
  );
}

// Hunk names a single-entry extension after its containing directory.
const extensionId = basename(import.meta.dir);

interface Shortcut {
  command: string;
  label: string;
  short: string;
  run: () => void;
}

function Shortcuts({
  pane,
  left,
  right,
}: {
  pane: ExtensionPaneProps;
  left: Shortcut;
  right?: Shortcut;
}) {
  function label(action: Shortcut, compact: boolean) {
    const key = pane.keybindings.getKeys(extensionId + "." + action.command)[0];
    const text = compact ? action.short : action.label;
    return key ? key + " " + text : text;
  }
  const available = pane.width - 2;
  const compact =
    Bun.stringWidth(label(left, false) + (right ? " " + label(right, false) : "")) > available;
  const a = label(left, compact);
  const b = right && label(right, compact);
  return (
    <box flexDirection="row" height={1} paddingX={1}>
      <text
        fg={pane.theme.accent}
        content={Bun.stringWidth(a) > available ? left.label : a}
        onMouseDown={(event) => {
          if (event.button === 0) left.run();
        }}
      />
      <box flexGrow={1} />
      {right && b && Bun.stringWidth(a + " " + b) <= available && (
        <text
          fg={pane.theme.accent}
          content={b}
          onMouseDown={(event) => {
            if (event.button === 0) right.run();
          }}
        />
      )}
    </box>
  );
}

export function FilesPane({ model, ...props }: ExtensionPaneProps & { model: PaneModel }) {
  const version = useSyncExternalStore(model.subscribe, model.version);
  const { files, selectedFileId, selectedHunkIndex, theme, width, height } = props;
  const { queue, showAll, canUndo } = model;
  const scroll = useRef<ScrollBoxRenderable | null>(null);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [top, setTop] = useState(0);
  const rows = useMemo(() => queue.visible(files, showAll), [queue, files, showAll, version]);
  const active = selectedFileId ? queue.entries.get(selectedFileId) : undefined;
  const total = queue.entries.size;
  const finished = total > 0 && queue.done === total;
  const remaining = total - queue.done;
  const viewingReviewed = !showAll && active?.done && !finished;
  const showActions = active && (!active.done || showAll) && height >= 6;
  const listHeight = Math.max(1, height - 2 - (viewingReviewed || showActions ? 1 : 0));

  useEffect(() => {
    if (!active) return;
    const dir = directory(active);
    setCollapsed((old) => {
      if (!old.has(dir)) return old;
      const next = new Set(old);
      next.delete(dir);
      return next;
    });
  }, [active?.file.id]);
  // Materialize only the rows around the viewport, including on large diffs.
  const lines = useMemo(() => {
    type Line =
      | { kind: "file"; entry: Entry }
      | { kind: "hunk"; entry: Entry; hunk: ExtensionDiffHunk }
      | { kind: "heading"; title: string }
      | { kind: "directory"; dir: string };
    const result: Line[] = [];
    const changed = rows.filter((e) => e.changed);
    const added = rows.filter((e) => !e.changed && e.added);
    const other = rows.filter((e) => !e.changed && !e.added);
    for (const { title, entries } of [
      { title: "Changed since review", entries: changed },
      { title: changed.length ? (showAll ? "Other files" : "To review") : "", entries: other },
      { title: added.length !== rows.length ? "New files" : "", entries: added },
    ]) {
      if (!entries.length) continue;
      if (title) result.push({ kind: "heading", title });
      const dirs = byDirectory(entries);
      for (const [dir, items] of dirs) {
        if (dir || dirs.size > 1) {
          result.push({ kind: "directory", dir });
          if (collapsed.has(dir)) continue;
        }
        for (const entry of items) {
          result.push({ kind: "file", entry });
          if (entry.checked.length > 1 && model.expanded.has(entry.file.path))
            for (const hunk of entry.file.hunks ?? []) result.push({ kind: "hunk", entry, hunk });
        }
      }
    }
    return result;
  }, [rows, collapsed, showAll, model]);

  useEffect(() => {
    const box = scroll.current;
    if (!box) return;
    const read = () => setTop(box.scrollTop);
    box.verticalScrollBar.on("change", read);
    box.viewport.on("resize", read);
    return () => {
      box.verticalScrollBar.off("change", read);
      box.viewport.off("resize", read);
    };
  }, []);
  useEffect(() => {
    const box = scroll.current;
    let i = lines.findIndex(
      (line) => line.kind === "file" && line.entry.file.id === selectedFileId,
    );
    if (!box || i < 0) return;
    if (selectedHunkIndex !== null && lines[i + 1]?.kind === "hunk") i += 1 + selectedHunkIndex;
    // Undo can add the last row while the scrollbox is still clamped to
    // the old height. Read the final geometry after OpenTUI handles resize.
    let pending = true;
    const resized = () => queueMicrotask(reveal);
    function reveal() {
      if (!box || !pending) return;
      if (i < box.scrollTop) box.scrollTop = i;
      else if (i >= box.scrollTop + listHeight) box.scrollTop = i - listHeight + 1;
      if (i >= box.scrollTop && i < box.scrollTop + listHeight) pending = false;
    }
    box.content.on("resize", resized);
    reveal();
    return () => {
      pending = false;
      box.content.off("resize", resized);
    };
  }, [selectedFileId, selectedHunkIndex, lines, listHeight]);
  const start = Math.max(0, Math.min(top, lines.length - height) - 5);
  const end = Math.min(lines.length, start + height + 10);
  const title = showAll ? "All files" : "Files to review";
  const hunkAction =
    active && active.checked.length > 1 && selectedHunkIndex !== null
      ? {
          command: "toggleHunk",
          label: active.checked[selectedHunkIndex] ? "Reopen hunk" : "Review hunk",
          short: "Hunk",
          run: () => model.toggle(active, props, selectedHunkIndex),
        }
      : undefined;
  const skip =
    active &&
    !active.done &&
    rows.length > 1 &&
    (!showAll || rows.some((e) => !e.done && e !== active))
      ? { command: "next", label: "Skip file", short: "Skip", run: () => model.skip(props) }
      : undefined;
  const empty = !total
    ? "No changes"
    : finished && !showAll
      ? total === 1
        ? "✓ File reviewed"
        : "✓ All " + total + " files reviewed"
      : !files.length
        ? "No matching files"
        : "No unreviewed matches";
  return (
    <box width="100%" height="100%" backgroundColor={theme.panel} flexDirection="column">
      <box flexDirection="row" height={1}>
        <text fg={theme.text} content={" " + title} />
        <box flexGrow={1} />
        <text fg={theme.accent} content={rows.length + " "} />
      </box>
      <scrollbox ref={scroll} width="100%" height={listHeight} scrollY={true} focused={false}>
        {!rows.length && (
          <box marginTop={1} paddingLeft={1}>
            <text fg={finished ? theme.badgeAdded : theme.text} content={empty} />
            {remaining > 0 && <text fg={theme.muted} content={remaining + " left in this diff"} />}
          </box>
        )}
        {start > 0 && <box height={start} flexShrink={0} />}
        {lines.slice(start, end).map((line, i) => {
          if (line.kind === "file")
            return (
              <FileRow key={line.entry.file.id} entry={line.entry} pane={props} model={model} />
            );
          if (line.kind === "hunk")
            return (
              <HunkRow
                key={"hunk-" + line.entry.file.id + "-" + line.hunk.index}
                entry={line.entry}
                hunk={line.hunk}
                pane={props}
                model={model}
              />
            );
          if (line.kind === "heading")
            return (
              <text
                key={"heading-" + line.title}
                height={1}
                fg={theme.accent}
                content={" " + line.title}
              />
            );
          const { dir } = line;
          return (
            <text
              key={"dir-" + (i + start)}
              height={1}
              fg={theme.muted}
              content={
                (collapsed.has(dir) ? " ▸ " : " ▾ ") + clip(dir ? dir + "/" : "./", width - 5)
              }
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                const next = new Set(collapsed);
                if (next.has(dir)) next.delete(dir);
                else next.add(dir);
                setCollapsed(next);
              }}
            />
          );
        })}
        {end < lines.length && <box height={lines.length - end} flexShrink={0} />}
      </scrollbox>
      {viewingReviewed && <text fg={theme.muted} height={1} content=" ✓ Viewing reviewed file" />}
      {showActions && (
        <Shortcuts
          pane={props}
          left={{
            command: "toggle",
            label: active.done ? "Reopen file" : "Review file",
            short: active.done ? "Reopen file" : "Review file",
            run: () => model.toggle(active, props),
          }}
          right={hunkAction ?? skip}
        />
      )}
      <Shortcuts
        pane={props}
        left={{
          command: "toggleHidden",
          label: showAll ? "Hide reviewed" : "Show all files",
          short: showAll ? "Hide reviewed" : "Show all",
          run: () => model.reveal(props),
        }}
        right={
          canUndo
            ? { command: "undo", label: "Undo", short: "Undo", run: () => model.undo(props) }
            : undefined
        }
      />
    </box>
  );
}
