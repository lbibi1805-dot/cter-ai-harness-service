import type { SkillHandler } from '../chat/application/interfaces/chat.interface';
import type { VaultDocumentSource } from '../agent/infrastructure/tools/readDocument.tool';
import { COVESTRO_INTERVIEW_SKILL, createCovestroInterviewHandler } from './interview/covestroInterview.handler';

export interface SkillsDeps {
  vaultDocuments: VaultDocumentSource;
  promptsDir?: string;
  /** INTERVIEW_COVESTRO_VAULT_PATH: override filesystem path for Covestro vault docs. */
  interviewVaultPath?: string;
  /** INTERVIEW_CONTEXT_MAX_TOKENS: cap the pre-compiled context block. */
  interviewContextMaxTokens?: number;
}

export function createSkillsMap(deps: SkillsDeps): Map<string, SkillHandler> {
  const skills = new Map<string, SkillHandler>();
  skills.set(COVESTRO_INTERVIEW_SKILL, createCovestroInterviewHandler({
    ...deps,
    ...(deps.interviewVaultPath ? { vaultPath: deps.interviewVaultPath } : {}),
    ...(deps.interviewContextMaxTokens ? { contextMaxTokens: deps.interviewContextMaxTokens } : {}),
  }));
  return skills;
}

export { COVESTRO_INTERVIEW_SKILL } from './interview/covestroInterview.handler';
