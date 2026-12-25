import { useEffect, useId, useState } from "react";
import type {
  ImportProjectRequest,
  ImportProjectResponse,
  RepositoryInspectionResponse,
} from "../../domain";
import { DialogFrame } from "./DialogFrame";
import { formatDisplayPath } from "../../displayPath";

function finalPathSegment(path: string): string {
  return path.trim().split(/[\/]+/).filter(Boolean).at(-1) ?? "";
}

interface OpenRepositoryDialogProps {
  open: boolean;
  existingProjectNames: string[];
  homeDirectory?: string;
  onClose: () => void;
  onInspectRepository: (
    repoPath: string,
  ) => Promise<RepositoryInspectionResponse>;
  onImportProject: (
    request: ImportProjectRequest,
  ) => Promise<ImportProjectResponse>;
}

export function OpenRepositoryDialog({
  open,
  existingProjectNames,
  homeDirectory,
  onClose,
  onInspectRepository,
  onImportProject,
}: OpenRepositoryDialogProps) {
  const pathId = useId();
  const nameId = useId();
  const [repoPath, setRepoPath] = useState("");
  const [projectName, setProjectName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [inspection, setInspection] =
    useState<RepositoryInspectionResponse | null>(null);
  const [loading, setLoading] = useState<"inspect" | "import" | null>(null);
  const [errors, setErrors] = useState<{
    repoPath?: string;
    projectName?: string;
    inspection?: string;
    request?: string;
  }>({});

  useEffect(() => {
    if (!open) {
      return;
    }

    setRepoPath("");
    setProjectName("");
    setNameEdited(false);
    setInspection(null);
    setLoading(null);
    setErrors({});
  }, [open]);

  if (!open) {
    return null;
  }

  const validateInputs = (enforceNameUniqueness: boolean): boolean => {
    const nextRepoPath = repoPath.trim();
    const nextProjectName = projectName.trim();
    const lowerNames = existingProjectNames.map((name) => name.toLowerCase());
    const nextErrors: {
      repoPath?: string;
      projectName?: string;
    } = {};

    if (!nextRepoPath) {
      nextErrors.repoPath = "Repository path is required.";
    }

    if (!nextProjectName) {
      nextErrors.projectName = "Project name is required.";
    } else if (
      enforceNameUniqueness &&
      !(inspection?.alreadyImported && inspection.existingProjectName) &&
      lowerNames.includes(nextProjectName.toLowerCase())
    ) {
      nextErrors.projectName = "Project name must be unique.";
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const inspect = async () => {
    // Inspection is the operation that determines whether this is a new
    // canonical repository or an existing project.  A duplicate display name
    // must not prevent that read-only check from running.
    if (!validateInputs(false)) {
      return;
    }

    setErrors({});
    setLoading("inspect");

    try {
      const input = repoPath.trim();
      const result = await onInspectRepository(input);
      setInspection(result);
      if (result.alreadyImported && result.existingProjectName) {
        setProjectName(result.existingProjectName);
      } else if (!nameEdited && (input === "~" || input === "~/")) {
        setProjectName(finalPathSegment(result.repoPath));
      }
    } catch (error) {
      setErrors({
        inspection:
          error instanceof Error
            ? error.message
            : "Repository inspection failed",
      });
    } finally {
      setLoading(null);
    }
  };

  const trustAndImport = async () => {
    if (!inspection) {
      setErrors({ inspection: "Inspect the repository first." });
      return;
    }

    if (!validateInputs(true)) {
      return;
    }

    setErrors({});
    setLoading("import");

    try {
      const confirmNativeTrust =
        inspection.trustBackend === "native" && !inspection.alreadyTrusted;
      await onImportProject({
        repoPath: inspection.repoPath,
        projectName: projectName.trim(),
        canonicalRoot: inspection.canonicalRoot,
        expectedHead: inspection.currentHead,
        ...(confirmNativeTrust ? { confirmTrust: true } : {}),
      });
      onClose();
    } catch (error) {
      setErrors({
        request:
          error instanceof Error ? error.message : "Trust and import failed",
      });
    } finally {
      setLoading(null);
    }
  };

  return (
    <DialogFrame title="Open repository" onClose={onClose}>
      <div className="dialog__body">
        <label className="dialog__field" htmlFor={pathId}>
          <span>Repository path</span>
          <input
            id={pathId}
            className="text-field"
            value={repoPath}
            onChange={(event) => {
              const nextPath = event.target.value;
              setRepoPath(nextPath);

              if (!nameEdited) {
                setProjectName(finalPathSegment(nextPath));
              }
            }}
          />
          <small className="dialog__hint">
            Machine path on the Coordinator host. Use ~ for its home directory.
          </small>
          {errors.repoPath ? (
            <small className="dialog__error">{errors.repoPath}</small>
          ) : null}
        </label>

        <label className="dialog__field" htmlFor={nameId}>
          <span>Project name</span>
          <input
            id={nameId}
            className="text-field"
            value={projectName}
            onChange={(event) => {
              setProjectName(event.target.value);
              setNameEdited(true);
            }}
          />
          {errors.projectName ? (
            <small className="dialog__error">{errors.projectName}</small>
          ) : null}
        </label>

        {inspection ? (
          <section
            className="dialog__summary"
            aria-label="Repository inspection"
          >
            {inspection.alreadyImported ? (
              <p className="dialog__summary-note" role="status">
                This canonical repository is already imported. It will retain
                its saved name, Owners, Workers, threads, worktree, and history.
              </p>
            ) : null}
            {inspection.alreadyImported ? (
              <div className="dialog__summary-row">
                <span className="dialog__summary-label">Existing project</span>
                <span className="dialog__summary-value">
                  {inspection.existingProjectName ??
                    "Already imported; reopen existing project"}
                </span>
              </div>
            ) : null}
            <div className="dialog__summary-row">
              <span className="dialog__summary-label">Canonical root</span>
              <span className="dialog__summary-value">
                <span
                  title={inspection.canonicalRoot}
                  aria-label={inspection.canonicalRoot}
                >
                  {formatDisplayPath(inspection.canonicalRoot, {
                    homeDirectory,
                  })}
                </span>
              </span>
            </div>
            <div className="dialog__summary-row">
              <span className="dialog__summary-label">Branch</span>
              <span className="dialog__summary-value">
                {inspection.currentBranch ?? "Detached HEAD"}
              </span>
            </div>
            <div className="dialog__summary-row">
              <span className="dialog__summary-label">Commit</span>
              <span className="dialog__summary-value">
                {inspection.currentHead === null
                  ? "No commits yet"
                  : `${inspection.shortHead ?? ""} ${inspection.currentHead}`}
              </span>
            </div>
            <div className="dialog__summary-row">
              <span className="dialog__summary-label">Status</span>
              <span className="dialog__summary-value">
                {inspection.clean ? "Clean" : "Dirty"}
              </span>
            </div>
            <div className="dialog__summary-row">
              <span className="dialog__summary-label">Trust</span>
              <span className="dialog__summary-value">
                {inspection.alreadyTrusted
                  ? "Already trusted"
                  : "Trust confirmation required"}
              </span>
            </div>
            {inspection.dirtyPaths.length > 0 ? (
              <pre className="dialog__summary-paths">
                {inspection.dirtyPaths.join("\n")}
              </pre>
            ) : null}
          </section>
        ) : null}

        {errors.inspection ? (
          <small className="dialog__error">{errors.inspection}</small>
        ) : null}
        {errors.request ? (
          <small className="dialog__error">{errors.request}</small>
        ) : null}
      </div>

      <footer className="dialog__footer">
        <button type="button" className="command-button" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="command-button"
          onClick={() => void inspect()}
          disabled={loading !== null}
        >
          Inspect repository
        </button>
        <button
          type="button"
          className="command-button command-button--primary"
          onClick={() => void trustAndImport()}
          disabled={!inspection || loading !== null}
        >
          {inspection?.trustBackend === "native" && !inspection.alreadyTrusted
            ? "Trust and open project"
            : inspection?.alreadyImported
              ? inspection.existingProjectOpen === false
                ? "Reopen project"
                : "Use existing project"
              : inspection?.trustBackend === "native"
                ? "Import project"
                : "Trust and import"}
        </button>
      </footer>
    </DialogFrame>
  );
}
