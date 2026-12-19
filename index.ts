import type { HunkExtensionAPI } from "hunkdiff/extension";
import { FilesPane } from "./pane";
import { registerReview } from "./review";
import { statePath } from "./storage";

export default function reviewed(hunk: HunkExtensionAPI) {
  registerReview(hunk, FilesPane, statePath);
}
