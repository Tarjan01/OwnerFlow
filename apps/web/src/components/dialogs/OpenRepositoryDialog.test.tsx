import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { RepositoryInspectionResponse } from "../../domain";
import { OpenRepositoryDialog } from "./OpenRepositoryDialog";

const baseInspection: RepositoryInspectionResponse = {
  repoPath: "/home/tester/repos/sample",
  canonicalRoot: "/home/tester/repos/sample",
  trustBackend: "app-server",
  commonDir: "/home/tester/repos/sample/.git",
  currentBranch: "main",
  currentHead: "abcdef0123456789abcdef0123456789abcdef01",
  shortHead: "abcdef0",
  clean: true,
  dirtyPaths: [],
  isBare: false,
  alreadyTrusted: true,
  trustKeyPath: 'projects."/home/tester/repos/sample".trust_level',
};

test.each([
  {
    input: "~/repos/sample",
    path: "/home/tester/repos/sample",
    name: "sample",
  },
  { input: "~", path: "/home/tester", name: "tester" },
])(
  "inspects and imports $input with the expanded repository path",
  async ({ input, path: repositoryPath, name }) => {
    const user = userEvent.setup();
    const inspection: RepositoryInspectionResponse = {
      ...baseInspection,
      repoPath: repositoryPath,
      canonicalRoot: repositoryPath,
      commonDir: repositoryPath + "/.git",
    };
    const onInspectRepository = vi.fn(async () => inspection);
    const onImportProject = vi.fn(async () => ({
      project: {} as never,
      inspection,
    }));

    render(
      <OpenRepositoryDialog
        open
        existingProjectNames={[]}
        homeDirectory="/home/tester"
        onClose={vi.fn()}
        onInspectRepository={onInspectRepository}
        onImportProject={onImportProject}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Open repository" });
    const path = within(dialog).getAllByRole("textbox")[0]!;
    await user.type(path, input);
    await user.click(
      within(dialog).getByRole("button", { name: "Inspect repository" }),
    );

    expect(onInspectRepository).toHaveBeenCalledWith(input);
    const canonicalRoot = await screen.findByLabelText(
      inspection.canonicalRoot,
    );
    expect(canonicalRoot).toHaveTextContent(input);
    expect(canonicalRoot).toHaveAttribute("title", inspection.canonicalRoot);

    await user.click(
      within(dialog).getByRole("button", { name: "Trust and import" }),
    );
    expect(onImportProject).toHaveBeenCalledWith({
      repoPath: inspection.repoPath,
      projectName: name,
      canonicalRoot: inspection.canonicalRoot,
      expectedHead: inspection.currentHead,
    });
  },
);

test("keeps the existing ability to enter absolute and relative paths", () => {
  const onInspectRepository = vi.fn(async () => baseInspection);
  render(
    <OpenRepositoryDialog
      open
      existingProjectNames={[]}
      homeDirectory="/home/tester"
      onClose={vi.fn()}
      onInspectRepository={onInspectRepository}
      onImportProject={vi.fn()}
    />,
  );
  const path = screen.getAllByRole("textbox")[0]!;
  fireEvent.change(path, { target: { value: "/var/repos/sample" } });
  expect(path).toHaveValue("/var/repos/sample");
  fireEvent.change(path, { target: { value: "../sample" } });
  expect(path).toHaveValue("../sample");
  expect(onInspectRepository).not.toHaveBeenCalled();
});

test.each([
  {
    alreadyImported: false,
    existingProjectOpen: undefined,
    expectedName: "sample",
  },
  {
    alreadyImported: true,
    existingProjectOpen: false,
    expectedName: "Existing",
  },
])(
  "native untrusted repository requires the explicit trust-and-open action (imported=$alreadyImported)",
  async ({ alreadyImported, existingProjectOpen, expectedName }) => {
    const user = userEvent.setup();
    const inspection: RepositoryInspectionResponse = {
      ...baseInspection,
      trustBackend: "native",
      alreadyTrusted: false,
      alreadyImported,
      existingProjectOpen,
      ...(alreadyImported
        ? {
            existingProjectId: "project-existing",
            existingProjectName: "Existing",
          }
        : {}),
    };
    const onInspectRepository = vi.fn(async () => inspection);
    const onImportProject = vi.fn(async () => ({
      project: {} as never,
      inspection,
    }));

    render(
      <OpenRepositoryDialog
        open
        existingProjectNames={[]}
        onClose={vi.fn()}
        onInspectRepository={onInspectRepository}
        onImportProject={onImportProject}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Open repository" });
    await user.type(within(dialog).getAllByRole("textbox")[0]!, "/repo");
    await user.click(
      within(dialog).getByRole("button", { name: "Inspect repository" }),
    );
    await screen.findByLabelText(inspection.canonicalRoot);
    if (!alreadyImported) {
      const nameInput = within(dialog).getAllByRole("textbox")[1]!;
      await user.clear(nameInput);
      await user.type(nameInput, expectedName);
    }

    const trustAndOpen = within(dialog).getByRole("button", {
      name: "Trust and open project",
    });
    await user.click(trustAndOpen);

    expect(onImportProject).toHaveBeenCalledWith({
      repoPath: inspection.repoPath,
      projectName: expectedName,
      canonicalRoot: inspection.canonicalRoot,
      expectedHead: inspection.currentHead,
      confirmTrust: true,
    });
  },
);

test.each([
  {
    trustBackend: "app-server" as const,
    alreadyImported: true,
    alreadyTrusted: false,
    existingProjectOpen: false,
    button: "Reopen project",
  },
  {
    trustBackend: "native" as const,
    alreadyImported: true,
    alreadyTrusted: true,
    existingProjectOpen: false,
    button: "Reopen project",
  },
])(
  "$trustBackend authorized/reopen action stays distinct from native consent",
  async ({
    trustBackend,
    alreadyImported,
    alreadyTrusted,
    existingProjectOpen,
    button,
  }) => {
    const user = userEvent.setup();
    const inspection: RepositoryInspectionResponse = {
      ...baseInspection,
      trustBackend,
      alreadyImported,
      alreadyTrusted,
      existingProjectOpen,
      existingProjectId: "project-existing",
      existingProjectName: "Existing",
    };
    const onInspectRepository = vi.fn(async () => inspection);
    const onImportProject = vi.fn(async () => ({
      project: {} as never,
      inspection,
    }));

    render(
      <OpenRepositoryDialog
        open
        existingProjectNames={[]}
        onClose={vi.fn()}
        onInspectRepository={onInspectRepository}
        onImportProject={onImportProject}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Open repository" });
    await user.type(within(dialog).getAllByRole("textbox")[0]!, "/repo");
    await user.click(
      within(dialog).getByRole("button", { name: "Inspect repository" }),
    );
    await screen.findByLabelText(inspection.canonicalRoot);
    await user.click(within(dialog).getByRole("button", { name: button }));

    expect(onImportProject).toHaveBeenCalledWith({
      repoPath: inspection.repoPath,
      projectName: "Existing",
      canonicalRoot: inspection.canonicalRoot,
      expectedHead: inspection.currentHead,
    });
  },
);
