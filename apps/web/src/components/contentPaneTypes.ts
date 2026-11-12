import type {
  ActionResponseRequest,
  Agent,
  Conversation,
  MemoryDocument,
  ModelCatalogState,
  Project,
  TemporarySession,
  UserDispatchMode,
} from "../domain";

export interface ContentPaneProps {
  project?: Project;
  temporarySession?: TemporarySession;
  document?: MemoryDocument;
  documentLoading?: boolean;
  conversation?: Conversation;
  agent?: Agent;
  modelCatalog?: ModelCatalogState;
  liveSendPhase?: {
    phase: "requesting" | "working";
    clientUserMessageId: string;
    body: string;
  };
  showBackButton: boolean;
  onBack: () => void;
  onOpenRepository: () => void;
  onOpenAddOwner: () => void;
  onOpenDeleteOwner: () => void;
  deleteOwnerPending?: boolean;
  projectClosePending?: boolean;
  onCompactOwner: () => void;
  compactPending?: boolean;
  ownerModelPending?: boolean;
  onChangeOwnerModel: (model: string, effort: string) => Promise<void> | void;
  onSendMessage: (request: {
    body: string;
    clientUserMessageId: string;
    dispatchMode: UserDispatchMode;
  }) => Promise<void> | void;
  onInterruptAgent: () => void;
  onRespondAction: (
    actionId: string,
    request: ActionResponseRequest,
  ) => Promise<void>;
  onInspectContext?: () => void;
  onSelectConversation?: (conversationId: string) => void;
  onRetryQueuedMessage?: (clientUserMessageId: string) => Promise<void> | void;
  onRemoveQueuedMessage?: (clientUserMessageId: string) => Promise<void> | void;
  onSteerQueuedMessage?: (clientUserMessageId: string) => Promise<void> | void;
}
