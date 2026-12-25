import type {
  ActionResponseRequest,
  Agent,
  AsyncChoiceQuestion,
  ConversationTimelinePage,
  Conversation,
  MemoryDocument,
  ModelCatalogState,
  Message,
  MessageImageAttachmentReference,
  Project,
  SteerQueuedMessageAuthor,
  SteerQueuedMessagesTarget,
  TemporarySession,
  TimelinePageAnchor,
  UserDispatchMode,
  UserMessageInputKind,
} from "../domain";
import type { ProjectDocumentReference } from "../projectDocumentReference";

export interface ConversationDraftState {
  draft: string;
  clientUserMessageId: string;
  dispatchMode: UserDispatchMode;
  inlineImageDrafts?: ConversationImageDraft[];
}

export interface ConversationImageDraft {
  id: string;
  placeholder: string;
  blob?: Blob;
}

export interface ComposerImageAttachment {
  reference: MessageImageAttachmentReference;
  blob?: Blob;
}

export type MessageSendOutcome = "accepted" | "queued";

export interface TimelinePageViewState {
  page?: ConversationTimelinePage;
  pageIndex: number;
  itemIds: string[];
  localSendOverlayIds?: string[];
  anchor?: TimelinePageAnchor;
  pinnedActionIds?: string[];
  loading: boolean;
  requestedPage?: number;
  requestedAnchor?: TimelinePageAnchor;
  error?: string;
}

export interface AsyncChoiceQuestionViewState {
  answer?: string;
  touched?: boolean;
  dismissed?: boolean;
  error?: string;
}

export interface ContentPaneProps {
  project?: Project;
  temporarySession?: TemporarySession;
  document?: MemoryDocument;
  documentLoading?: boolean;
  conversation?: Conversation;
  timelinePage?: TimelinePageViewState;
  onRequestTimelinePage?: (
    pageIndex: number,
    anchor?: TimelinePageAnchor,
  ) => void;
  asyncChoiceStates?: Record<string, AsyncChoiceQuestionViewState>;
  modelCatalog?: ModelCatalogState;
  onChangeAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  onDraftAsyncChoiceAnswer?: (questionId: string, answer: string) => void;
  onSubmitAsyncChoice?: (
    question: AsyncChoiceQuestion,
    answer: string,
    dispatchMode: UserDispatchMode,
    inputKind: UserMessageInputKind,
  ) => Promise<void>;
  onRevertMessage?: (message: Message) => Promise<void>;
  revertVerificationPending?: boolean;
  agent?: Agent;
  liveSendPhase?: {
    phase: "requesting" | "working";
    clientUserMessageId: string;
    body: string;
  };
  draftState?: ConversationDraftState;
  onDraftChange?: (state: ConversationDraftState) => void;
  onClearDraftIfCurrent?: (input: {
    clientUserMessageId: string;
    body: string;
  }) => void;
  showBackButton: boolean;
  onBack: () => void;
  onOpenRepository: () => void;
  onOpenAddOwner: () => void;
  onOpenDeleteOwner: () => void;
  deleteOwnerPending?: boolean;
  projectClosePending?: boolean;
  onCompactAgent: () => void;
  compactPending?: boolean;
  ownerModelPending?: boolean;
  onOpenOwnerSettings: () => void;
  onSendMessage: (request: {
    body: string;
    clientUserMessageId: string;
    dispatchMode: UserDispatchMode;
    appendToTurnId?: string;
    inputKind?: UserMessageInputKind;
    inlineImages?: ComposerImageAttachment[];
  }) => Promise<MessageSendOutcome | undefined> | void;
  onInterruptAgent: () => void;
  onRespondAction: (
    actionId: string,
    request: ActionResponseRequest,
  ) => Promise<void>;
  onInspectContext?: () => void;
  onSelectConversation?: (conversationId: string) => void;
  onRetryQueuedMessage?: (clientUserMessageId: string) => Promise<void> | void;
  onRemoveQueuedMessage?: (clientUserMessageId: string) => Promise<void> | void;
  onSteerQueuedMessages?: (
    target: SteerQueuedMessagesTarget,
    author?: SteerQueuedMessageAuthor,
  ) => Promise<boolean | void> | boolean | void;
  onOpenImageReference?: (source: string) => boolean;
  onOpenDocumentReference?: (reference: ProjectDocumentReference) => boolean;
  onOpenMermaidDiagram?: (source: string) => boolean;
  homeDirectory?: string;
  worktreePath?: string;
}
