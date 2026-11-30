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
  type ArtifactArchiveScope,
  type ArtifactWorkerScope,
} from "./store";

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
  getArchives(projectId: string): readonly ArtifactArchiveMetadata[];
  persistSubmittedArtifact(
    projectId: string,
    workerId: string,
    metadata: ArtifactDocumentMetadata,
  ): Promise<void>;
}

function workerScope(
  project: Project,
  ownerId: string,
  workerId: string,
  workerName: string,
): ArtifactWorkerScope {
  return {
    project: {
      projectId: project.id,
      repoRoot: project.repoPath,
      storageMode: project.artifactStorage?.mode ?? "app-data",
    },
    ownerId,
    workerId,
    workerName,
  };
}

function archiveScope(
  project: Project,
  ownerId: string,
  workerName: string,
): ArtifactArchiveScope {
  return {
    project: {
      projectId: project.id,
      repoRoot: project.repoPath,
      storageMode: project.artifactStorage?.mode ?? "app-data",
    },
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
      workerScope(project, ownerId, workerId, workerName),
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
  ): Promise<Array<ArtifactDocumentMetadata | ArtifactArchiveMetadata>> {
    const project = this.project(projectId);
    if (!archived) {
      const entries: ArtifactDocumentMetadata[] = [];
      for (const worker of project.workers ?? []) {
        if (
          (ownerId !== undefined && worker.ownerId !== ownerId) ||
          (workerName !== undefined && worker.name !== workerName)
        )
          continue;
        entries.push(
          ...(await this.store.list(
            workerScope(project, worker.ownerId, worker.id, worker.name),
            worker.artifacts ?? [],
          )),
        );
      }
      return entries.sort(
        (left, right) =>
          Date.parse(right.submittedAt) - Date.parse(left.submittedAt),
      );
    }
    const entries: ArtifactArchiveMetadata[] = [];
    for (const archive of this.host.getArchives(projectId)) {
      if (
        (ownerId !== undefined && archive.ownerId !== ownerId) ||
        (workerName !== undefined && archive.workerName !== workerName)
      )
        continue;
      entries.push(
        ...(await this.store.listArchived(
          archiveScope(project, archive.ownerId, archive.workerName),
          [archive],
        )),
      );
    }
    return entries.sort(
      (left, right) =>
        Date.parse(right.archivedAt) - Date.parse(left.archivedAt),
    );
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
        archiveScope(project, archive.ownerId, archive.workerName),
        reference,
        archive,
      );
    }
    const worker = matchingWorkers[0];
    if (worker) {
      return this.store.read(
        workerScope(project, worker.ownerId, worker.id, worker.name),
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
      workerScope(project, ownerId, workerId, worker.name),
      (worker.artifacts ?? []).filter(
        (artifact) => artifact.submittedTurnId === turnId,
      ),
    );
    return metadata.map((entry) =>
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
      workerScope(project, ownerId, workerId, workerName),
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
      workerScope(project, ownerId, workerId, workerName),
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
      workerScope(project, input.ownerId, input.workerId, input.workerName),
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
      workerScope(project, worker.ownerId, worker.id, worker.name),
    ).workerStagingRoot;
  }
}
