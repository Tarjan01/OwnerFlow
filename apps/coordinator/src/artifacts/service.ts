import type {
  ArtifactArchiveMetadata,
  ArtifactDocumentContent,
  ArtifactDocumentMetadata,
  Project,
  Worker,
} from "@ownerflow/shared";
import { workerNameReference } from "@ownerflow/shared";
import {
  ArtifactReferenceAmbiguityError,
  ArtifactStore,
  type ArtifactListEntry,
  type ArtifactArchiveScope,
  type ArtifactWorkerScope,
} from "./store";

export type { ArtifactListEntry } from "./store";

export function displayArtifactListEntry(
  entry: ArtifactListEntry,
): ArtifactDocumentMetadata | ArtifactArchiveMetadata {
  return {
    ...entry.metadata,
    ...(entry.missing
      ? { documentName: entry.metadata.documentName + " (missing)" }
      : {}),
  };
}

export class ArtifactProjectNotFoundError extends Error {
  constructor() {
    super("Project not found");
    this.name = "ArtifactProjectNotFoundError";
  }
}

export class ArtifactNotFoundError extends Error {
  constructor() {
    super("Artifact reference was not found");
    this.name = "ArtifactNotFoundError";
  }
}

export interface ArtifactServiceHost {
  getProject(projectId: string): Project | undefined;
  getOwnerRoot(projectId: string, ownerId: string): string;
  getArchives(projectId: string): readonly ArtifactArchiveMetadata[];
  persistSubmittedArtifact(
    projectId: string,
    workerId: string,
    metadata: ArtifactDocumentMetadata,
  ): Promise<void>;
}

function workerScope(
  ownerRoot: string,
  ownerId: string,
  workerId: string,
  workerName: string,
): ArtifactWorkerScope {
  return {
    ownerRoot,
    ownerId,
    workerId,
    workerName,
  };
}

function archiveScope(
  ownerRoot: string,
  ownerId: string,
  workerName: string,
): ArtifactArchiveScope {
  return {
    ownerRoot,
    ownerId,
    workerName,
  };
}

export class ArtifactService {
  private readonly store = new ArtifactStore();

  constructor(private readonly host: ArtifactServiceHost) {}

  private project(projectId: string): Project {
    const project = this.host.getProject(projectId);
    if (!project) throw new ArtifactProjectNotFoundError();
    return project;
  }

  async submit(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
    path: string,
  ): Promise<ArtifactDocumentMetadata> {
    const project = this.project(projectId);
    const worker = project.workers?.find(
      (entry) =>
        entry.id === workerId &&
        entry.ownerId === ownerId &&
        entry.name === workerName,
    );
    if (!worker) throw new Error("Worker not found");
    const submittedTurnId = project.agents.find(
      (agent) => agent.kind === "worker" && agent.id === workerId,
    )?.activeTurnId;
    return this.store.submit(
      workerScope(
        this.host.getOwnerRoot(projectId, ownerId),
        ownerId,
        workerId,
        workerName,
      ),
      path,
      {
        existingArtifacts: worker.artifacts,
        existingArchives: this.host.getArchives(projectId),
        submittedTurnId,
        persistMetadata: (metadata) =>
          this.host.persistSubmittedArtifact(projectId, workerId, metadata),
      },
    );
  }

  async list(
    projectId: string,
    ownerId: string | undefined,
    workerName: string | undefined,
    archived: boolean,
  ): Promise<ArtifactListEntry[]> {
    const project = this.project(projectId);
    if (!archived) {
      const entries: ArtifactListEntry[] = [];
      for (const worker of project.workers ?? []) {
        if (
          (ownerId !== undefined && worker.ownerId !== ownerId) ||
          (workerName !== undefined && worker.name !== workerName)
        )
          continue;
        entries.push(
          ...(await this.store.list(
            workerScope(
              this.host.getOwnerRoot(projectId, worker.ownerId),
              worker.ownerId,
              worker.id,
              worker.name,
            ),
            worker.artifacts ?? [],
          )),
        );
      }
      return entries.sort(
        (left, right) =>
          Date.parse(right.metadata.submittedAt) -
          Date.parse(left.metadata.submittedAt),
      );
    }
    const entries: ArtifactListEntry[] = [];
    for (const archive of this.host.getArchives(projectId)) {
      if (
        (ownerId !== undefined && archive.ownerId !== ownerId) ||
        (workerName !== undefined && archive.workerName !== workerName)
      )
        continue;
      entries.push(
        ...(await this.store.listArchived(
          archiveScope(
            this.host.getOwnerRoot(projectId, archive.ownerId),
            archive.ownerId,
            archive.workerName,
          ),
          [archive],
        )),
      );
    }
    return entries.sort(
      (left, right) =>
        Date.parse((right.metadata as ArtifactArchiveMetadata).archivedAt) -
        Date.parse((left.metadata as ArtifactArchiveMetadata).archivedAt),
    );
  }

  async missingArchivedArtifactReferences(
    projectId: string,
    ownerId: string,
    metadata: readonly ArtifactArchiveMetadata[],
  ): Promise<Set<string>> {
    this.project(projectId);
    const missingReferences = new Set<string>();
    for (const archive of metadata) {
      if (archive.ownerId !== ownerId) continue;
      const entries = await this.store.listArchived(
        archiveScope(
          this.host.getOwnerRoot(projectId, ownerId),
          ownerId,
          archive.workerName,
        ),
        [archive],
      );
      if (entries[0]?.missing) {
        missingReferences.add(archive.archiveReference);
      }
    }
    return missingReferences;
  }

  async read(
    projectId: string,
    ownerId: string | undefined,
    reference: string,
  ): Promise<ArtifactDocumentContent> {
    const separator = reference.indexOf("/");
    if (separator <= 0 || separator !== reference.lastIndexOf("/")) {
      throw new Error("Artifact reference is invalid");
    }
    const workerName = reference.slice(0, separator);
    const documentReference = reference.slice(separator + 1);
    const project = this.project(projectId);
    const matchingArchives = this.host
      .getArchives(projectId)
      .filter(
        (archive) =>
          (ownerId === undefined || archive.ownerId === ownerId) &&
          archive.workerName === workerName &&
          archive.archiveReference === reference,
      );
    const matchingWorkers = (project.workers ?? []).filter(
      (worker) =>
        (ownerId === undefined || worker.ownerId === ownerId) &&
        worker.name === workerName &&
        worker.artifacts?.some(
          (entry) => entry.documentName === documentReference,
        ),
    );
    if (
      matchingArchives.some((archive) =>
        matchingWorkers.some((worker) => worker.ownerId === archive.ownerId),
      )
    )
      throw new ArtifactReferenceAmbiguityError();
    const archive = matchingArchives[0];
    if (archive) {
      return this.store.readArchived(
        archiveScope(
          this.host.getOwnerRoot(projectId, archive.ownerId),
          archive.ownerId,
          archive.workerName,
        ),
        reference,
        archive,
      );
    }
    const worker = matchingWorkers[0];
    if (worker) {
      return this.store.read(
        workerScope(
          this.host.getOwnerRoot(projectId, worker.ownerId),
          worker.ownerId,
          worker.id,
          worker.name,
        ),
        reference,
        worker.artifacts ?? [],
      );
    }
    throw new ArtifactNotFoundError();
  }

  async listTurnArtifactReferences(
    projectId: string,
    ownerId: string,
    workerId: string,
    turnId: string,
  ): Promise<string[]> {
    const project = this.host.getProject(projectId);
    const worker = project?.workers?.find(
      (entry) => entry.id === workerId && entry.ownerId === ownerId,
    );
    if (!project || !worker)
      throw new Error("Worker artifact scope is unavailable");
    const metadata = await this.store.list(
      workerScope(
        this.host.getOwnerRoot(projectId, ownerId),
        ownerId,
        workerId,
        worker.name,
      ),
      (worker.artifacts ?? []).filter(
        (artifact) => artifact.submittedTurnId === turnId,
      ),
    );
    if (metadata.some((entry) => entry.missing)) {
      throw new Error("Artifact submitted file does not exist");
    }
    return metadata
      .map((entry) => entry.metadata)
      .map((entry) =>
        workerNameReference(entry.workerName, entry.documentName),
      );
  }

  async prepareStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<string> {
    const project = this.host.getProject(projectId);
    if (!project) throw new Error("Project not found");
    return this.store.prepareStaging(
      workerScope(
        this.host.getOwnerRoot(projectId, ownerId),
        ownerId,
        workerId,
        workerName,
      ),
    );
  }

  async removeStaging(
    projectId: string,
    ownerId: string,
    workerId: string,
    workerName: string,
  ): Promise<void> {
    const project = this.host.getProject(projectId);
    if (!project) return;
    await this.store.removeStaging(
      workerScope(
        this.host.getOwnerRoot(projectId, ownerId),
        ownerId,
        workerId,
        workerName,
      ),
    );
  }

  async archive(input: {
    projectId: string;
    ownerId: string;
    workerId: string;
    workerName: string;
    archiveAt: string;
  }): Promise<ArtifactArchiveMetadata[]> {
    const project = this.project(input.projectId);
    const worker = project.workers?.find(
      (entry) =>
        entry.id === input.workerId &&
        entry.ownerId === input.ownerId &&
        entry.name === input.workerName,
    );
    if (!worker) throw new Error("Worker artifact scope is unavailable");
    const result = await this.store.archive(
      workerScope(
        this.host.getOwnerRoot(input.projectId, input.ownerId),
        input.ownerId,
        input.workerId,
        input.workerName,
      ),
      worker.artifacts ?? [],
      input.archiveAt,
      { existingMetadata: this.host.getArchives(input.projectId) },
    );
    return result.metadata;
  }

  stagingPath(
    project: Project,
    worker: Pick<Worker, "ownerId" | "id" | "name">,
  ): string {
    return this.store.paths(
      workerScope(
        this.host.getOwnerRoot(project.id, worker.ownerId),
        worker.ownerId,
        worker.id,
        worker.name,
      ),
    ).workerStagingRoot;
  }
}
