import type { MemoryDocument, Project } from "../domain";
import { ContentHeader } from "./ContentHeader";
import { MarkdownContent } from "./MarkdownContent";
import type { ContentPaneProps } from "./contentPaneTypes";
import { ConversationPane } from "./conversation/ConversationPane";

function EmptyState({
  project,
  projectClosePending = false,
  onOpenRepository,
  onOpenAddOwner,
}: Pick<
  ContentPaneProps,
  "project" | "onOpenRepository" | "onOpenAddOwner" | "projectClosePending"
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
                {worktree.removed ? "Worktree removed" : worktree.worktreePath}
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
  timelinePage,
  onRequestTimelinePage,
  asyncChoiceStates,
  onChangeAsyncChoiceAnswer,
  onSubmitAsyncChoice,
  onRevertMessage,
  revertVerificationPending,
  draftState,
  onDraftChange,
  onClearDraftIfCurrent,
  agent,
  modelCatalog,
  liveSendPhase,
  showBackButton,
  onBack,
  onOpenRepository,
  onOpenAddOwner,
  onOpenDeleteOwner,
  deleteOwnerPending,
  projectClosePending,
  onCompactOwner,
  compactPending,
  ownerModelPending,
  onChangeOwnerModel,
  onSendMessage,
  onInterruptAgent,
  onRespondAction,
  onInspectContext,
  onSelectConversation,
  onRetryQueuedMessage,
  onRemoveQueuedMessage,
  onSteerQueuedMessage,
  onOpenImageReference,
  onOpenDocumentReference,
  onOpenMermaidDiagram,
}: ContentPaneProps) {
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
          onSubmitAsyncChoice={onSubmitAsyncChoice}
          onRevertMessage={onRevertMessage}
          revertVerificationPending={revertVerificationPending}
          draftState={draftState}
          onDraftChange={onDraftChange}
          onClearDraftIfCurrent={onClearDraftIfCurrent}
          modelCatalog={modelCatalog}
          liveSendPhase={liveSendPhase}
          showBackButton={showBackButton}
          onBack={onBack}
          onSendMessage={onSendMessage}
          onOpenDeleteOwner={onOpenDeleteOwner}
          deleteOwnerPending={deleteOwnerPending}
          projectClosePending={projectClosePending}
          onCompactOwner={onCompactOwner}
          compactPending={compactPending}
          ownerModelPending={ownerModelPending}
          onChangeOwnerModel={onChangeOwnerModel}
          onInterruptAgent={onInterruptAgent}
          onRespondAction={onRespondAction}
          onInspectContext={onInspectContext}
          onSelectConversation={onSelectConversation}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessage={onSteerQueuedMessage}
        />
      ) : !project ? (
        <EmptyState
          project={project}
          projectClosePending={projectClosePending}
          onOpenRepository={onOpenRepository}
          onOpenAddOwner={onOpenAddOwner}
        />
      ) : document ? (
        <DocumentPane
          project={project}
          document={document}
          loading={documentLoading}
          showBackButton={showBackButton}
          onBack={onBack}
        />
      ) : conversation && project ? (
        <ConversationPane
          project={project}
          conversation={conversation}
          timelinePage={timelinePage}
          onRequestTimelinePage={onRequestTimelinePage}
          asyncChoiceStates={asyncChoiceStates}
          onChangeAsyncChoiceAnswer={onChangeAsyncChoiceAnswer}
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
          onCompactOwner={onCompactOwner}
          compactPending={compactPending}
          ownerModelPending={ownerModelPending}
          onChangeOwnerModel={onChangeOwnerModel}
          onInterruptAgent={onInterruptAgent}
          onRespondAction={onRespondAction}
          onInspectContext={onInspectContext}
          onSelectConversation={onSelectConversation}
          onRetryQueuedMessage={onRetryQueuedMessage}
          onRemoveQueuedMessage={onRemoveQueuedMessage}
          onSteerQueuedMessage={onSteerQueuedMessage}
          onOpenImageReference={onOpenImageReference}
          onOpenDocumentReference={onOpenDocumentReference}
          onOpenMermaidDiagram={onOpenMermaidDiagram}
        />
      ) : (
        <EmptyState
          project={project}
          projectClosePending={projectClosePending}
          onOpenRepository={onOpenRepository}
          onOpenAddOwner={onOpenAddOwner}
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
}: {
  project: Project;
  document: MemoryDocument;
  loading?: boolean;
  showBackButton: boolean;
  onBack: () => void;
}) {
  return (
    <>
      <ContentHeader
        title={document.title}
        project={project}
        showBackButton={showBackButton}
        onBack={onBack}
        sampleOrigin={document.origin}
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
