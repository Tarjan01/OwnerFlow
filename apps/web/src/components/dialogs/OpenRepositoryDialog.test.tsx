import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { RepositoryInspectionResponse } from "../../domain";
import { OpenRepositoryDialog } from "./OpenRepositoryDialog";

const baseInspection: RepositoryInspectionResponse = {
  repoPath: "/home/tester/repos/sample",
  canonicalRoot: "/home/tester/repos/sample",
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
