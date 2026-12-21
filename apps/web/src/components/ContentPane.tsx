import type { MemoryDocument, Project } from "../domain";
import { ContentHeader } from "./ContentHeader";
import { MarkdownContent } from "./MarkdownContent";
import type { ContentPaneProps } from "./contentPaneTypes";
import { ConversationPane } from "./conversation/ConversationPane";
import { formatDisplayPath, ownerWorktreeDisplayId } from "../displayPath";

function EmptyState({
  project,
  projectClosePending = false,
  onOpenRepository,
  onOpenAddOwner,
  homeDirectory,
}: Pick<
  ContentPaneProps,
  | "project"
  | "onOpenRepository"
  | "onOpenAddOwner"
  | "projectClosePending"
  | "homeDirectory"
>) {
  if (!project) {
    return (
      <section className="empty-state">
        <h1>No project</h1>
        <button
          type="button"
          className="command-button"
          onClick={onOpenRepository}
        >
          Open repository
        </button>
      </section>
    );
  }

  const hasOwner = project.agents.some((agent) => agent.kind === "owner");

  return (
    <section className="empty-state">
      <h1>{project.name}</h1>
      <p>
        {!hasOwner
          ? project.retainedWorktrees?.length
            ? "No live Owner. Review retained worktree status below."
            : "No Owner yet."
          : "Select a document or conversation."}
      </p>
      {!hasOwner && project.retainedWorktrees?.length ? (
        <div className="empty-state__retained">
          {project.retainedWorktrees.map((worktree) => (
            <div key={worktree.worktreePath}>
              <strong>
                {worktree.removed ? "Branch retained" : "Worktree retained"}
              </strong>
              <span>{worktree.branch}</span>
              <small>
                {worktree.removed ? (
                  "Worktree removed"
                ) : (
                  <span
                    title={worktree.worktreePath}
                    aria-label={worktree.worktreePath}
                  >
                    {formatDisplayPath(worktree.worktreePath, {
                      homeDirectory,
                    })}
                  </span>
                )}
              </small>
              {worktree.status ? (
                <small>
                  {worktree.status.availability === "available"
                    ? worktree.status.clean
                      ? "Clean"
                      : "Changed"
                    : worktree.status.availability}
                </small>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <button
        type="button"
        className="command-button"
        onClick={onOpenAddOwner}
        disabled={projectClosePending}
      >
        Add Owner
      </button>
    </section>
  );
}

export function ContentPane({
  project,
  temporarySession,
  document,
  documentLoading,
  conversation,
  modelCatalog,
  timelinePage,
  onRequestTimelinePage,
  asyncChoiceStates,
  onChangeAsyncChoiceAnswer,
  onDraftAsyncChoiceAnswer,
  onSubmitAsyncChoice,
  onRevertMessage,
  revertVerificationPending,
  draftState,
  onDraftChange,
  onClearDraftIfCurrent,
  agent,
  liveSendPhase,
  showBackButton,
  onBack,
  onOpenRepository,
  onOpenAddOwner,
  onOpenDeleteOwner,
  deleteOwnerPending,
  projectClosePending,
  onCompactAgent,
  compactPending,
  ownerModelPending,
  onOpenOwnerSettings,
  onSendMessage,
  onInterruptAgent,
  onRespondAction,
  onInspectContext,
  onSelectConversation,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessages,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
  homeDirectory,
  worktreePath,
}: ContentPaneProps) {
  const formatPath = (path: string) =>
    formatDisplayPath(path, {
      repositoryPath: project?.repoPath,
      worktreePath,
      worktreeId: ownerWorktreeDisplayId(project, agent),
      homeDirectory,
    });
  return (
    <main className="content-pane" role="main" aria-label="Content">
      {temporarySession && conversation ? (
        <ConversationPane
          project={undefined}
          temporarySession={temporarySession}
          conversation={conversation}
          timelinePage={timelinePage}
          onRequestTimelinePage={onRequestTimelinePage}
          asyncChoiceStates={asyncChoiceStates}
          onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
          onDraftAsyncChoiceAnswer={onDraftAsyncChoiceAnswer}
          onSubmitAsyncChoice={onSubmitAsyncChoice}
          onRevertMessage={onRevertMessage}
          revertVerificationPending={revertVerificationPending}
          draftState={draftState}
          onDraftChange={onDraftChange}
          onClearDraftIfCurrent={onClearDraftIfCurrent}
          liveSendPhase={liveSendPhase}
          showBackButton={showBackButton}
          onBack={onBack}
          onSendMessage={onSendMessage}
          onOpenDeleteOwner={onOpenDeleteOwner}
          deleteOwnerPending={deleteOwnerPending}
          projectClosePending={projectClosePending}
          onCompactAgent={onCompactAgent}
          compactPending={compactPending}
          ownerModelPending={ownerModelPending}
          onOpenOwnerSettings={onOpenOwnerSettings}
          onInterruptAgent={onInterruptAgent}
          onRespondAction={onRespondAction}
          onInspectContext={onInspectContext}
          onSelectConversation={onSelectConversation}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessages={onSteerQueuedMessages}
          formatPath={formatPath}
        />
      ) : !project ? (
        <EmptyState
          project={project}
          projectClosePending={projectClosePending}
          onOpenRepository={onOpenRepository}
          onOpenAddOwner={onOpenAddOwner}
          homeDirectory={homeDirectory}
        />
      ) : document ? (
        <DocumentPane
          project={project}
          document={document}
          loading={documentLoading}
          showBackButton={showBackButton}
          onBack={onBack}
          formatPath={formatPath}
        />
      ) : conversation && project ? (
        <ConversationPane
          project={project}
          conversation={conversation}
          timelinePage={timelinePage}
          onRequestTimelinePage={onRequestTimelinePage}
          asyncChoiceStates={asyncChoiceStates}
          onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
          onDraftAsyncChoiceAnswer={onDraftAsyncChoiceAnswer}
          onSubmitAsyncChoice={onSubmitAsyncChoice}
          onRevertMessage={onRevertMessage}
          revertVerificationPending={revertVerificationPending}
          draftState={draftState}
          onDraftChange={onDraftChange}
          onClearDraftIfCurrent={onClearDraftIfCurrent}
          agent={agent}
          modelCatalog={modelCatalog}
          liveSendPhase={liveSendPhase}
          showBackButton={showBackButton}
          onBack={onBack}
          onSendMessage={onSendMessage}
          onOpenDeleteOwner={onOpenDeleteOwner}
          deleteOwnerPending={deleteOwnerPending}
          projectClosePending={projectClosePending}
          onCompactAgent={onCompactAgent}
          compactPending={compactPending}
          ownerModelPending={ownerModelPending}
          onOpenOwnerSettings={onOpenOwnerSettings}
          onInterruptAgent={onInterruptAgent}
          onRespondAction={onRespondAction}
          onInspectContext={onInspectContext}
          onSelectConversation={onSelectConversation}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessages={onSteerQueuedMessages}
          onOpenImageReference={onOpenImageReference}
          onOpenDocumentReference={onOpenDocumentReference}
          onOpenMermaidDiagram={onOpenMermaidDiagram}
          formatPath={formatPath}
          worktreePath={worktreePath}
        />
      ) : (
        <EmptyState
          project={project}
          projectClosePending={projectClosePending}
          onOpenRepository={onOpenRepository}
          onOpenAddOwner={onOpenAddOwner}
          homeDirectory={homeDirectory}
        />
      )}
    </main>
  );
}

function DocumentPane({
  project,
  document,
  loading = false,
  showBackButton,
  onBack,
  formatPath,
}: {
  project: Project;
  document: MemoryDocument;
  loading?: boolean;
  showBackButton: boolean;
  onBack: () => void;
  formatPath: (path: string) => string;
}) {
  return (
    <>
      <ContentHeader
        title={document.title}
        project={project}
        showBackButton={showBackButton}
        onBack={onBack}
        sampleOrigin={document.origin}
        formatPath={formatPath}
      />
      <div className="content-body content-body--document">
        {loading ||
        (document.loadState === "unloaded" &&
          document.markdown === undefined) ? (
          <p aria-live="polite">Loading document...</p>
        ) : document.loadState === "unavailable" ? (
          <p role="alert">{document.error ?? "Document is unavailable"}</p>
        ) : (
          <MarkdownContent>{document.markdown ?? ""}</MarkdownContent>
        )}
      </div>
    </>
  );
}
