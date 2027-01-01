import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../../../shared/logging/logger';
import type { VaultDocumentSource } from '../../agent/infrastructure/tools/readDocument.tool';
import type { SkillHandler } from '../../chat/application/interfaces/chat.interface';

export const COVESTRO_INTERVIEW_SKILL = 'covestro-interview';

const CONTEXT_PLACEHOLDER = '{{context}}';
const CHARS_PER_TOKEN_ESTIMATE = 4;

function readLocalFile(absolutePath: string): string | null {
  try {
    return fs.readFileSync(absolutePath, 'utf-8');
  } catch {
    return null;
  }
}

const CWS_FILES = [
  'candidate-profile/projects/cws/01-overview.md',
  'candidate-profile/projects/cws/01-high-level-design.md',
  'candidate-profile/projects/cws/02-low-level-design.md',
  'candidate-profile/projects/cws/03-operations-and-scenarios.md',
  'candidate-profile/projects/cws/04-c4-containers-components.md',
  'candidate-profile/projects/cws/05-cdk-infrastructure.md',
  'candidate-profile/projects/cws/06-design-review.md',
  'candidate-profile/projects/cws/07-sla-report-extension.md',
];

const ACF_FILES = [
  'question-bank/en/acf/01-a-architecture.md',
  'question-bank/en/acf/02-b-serverless-timeouts.md',
  'question-bank/en/acf/03-c-data-layer.md',
  'question-bank/en/acf/04-d-security-identity.md',
  'question-bank/en/acf/05-e-cdk-cicd.md',
  'question-bank/en/acf/06-f-debugging.md',
  'question-bank/en/acf/07-g-judgment-ai.md',
];

const READINESS_FILES = [
  'study-notes/en/01-readiness-brief.md',
];

const CANDIDATE_FILES = [
  'candidate-profile/00-cv-facts.md',
];

const ALL_CONTEXT_FILES = [...CWS_FILES, ...ACF_FILES, ...READINESS_FILES, ...CANDIDATE_FILES];

export interface CovestroInterviewHandlerDeps {
  vaultDocuments: VaultDocumentSource;
  promptsDir?: string;
  /** INTERVIEW_COVESTRO_VAULT_PATH: override filesystem path for vault docs; absent = read via VaultDocumentSource (R2/Pinecone). */
  vaultPath?: string;
  /** INTERVIEW_CONTEXT_MAX_TOKENS: cap the pre-compiled context block; absent = no cap (default ~25k). */
  contextMaxTokens?: number;
}

export function createCovestroInterviewHandler(deps: CovestroInterviewHandlerDeps): SkillHandler {
  let cachedPrompt: string | null = null;
  let building: Promise<string> | null = null;

  async function compile(): Promise<string> {
    const templatePath = path.resolve(deps.promptsDir ?? 'prompts', 'skills/interview/covestro-system.md');
    let template: string;
    try {
      template = fs.readFileSync(templatePath, 'utf-8');
      const frontmatterEnd = template.indexOf('---', template.indexOf('---') + 3);
      if (frontmatterEnd !== -1) template = template.slice(frontmatterEnd + 3).trim();
    } catch {
      logger.warn(`[skill:covestro-interview] prompt template not found at ${templatePath} — using inline fallback`);
      template = 'You are an interview preparation coach for the Covestro ACF interview.\n\n{{context}}';
    }

    const sections: string[] = [];
    let loaded = 0;
    let missing = 0;
    const source = deps.vaultPath ? 'filesystem' : 'vault';
    for (const filePath of ALL_CONTEXT_FILES) {
      try {
        const content = deps.vaultPath
          ? readLocalFile(path.join(deps.vaultPath, filePath))
          : await deps.vaultDocuments.readDocument(filePath);
        if (content) {
          sections.push(`<!-- ${filePath} -->\n${content.trim()}`);
          loaded++;
        } else {
          sections.push(`<!-- ${filePath}: not available -->`);
          missing++;
        }
      } catch {
        sections.push(`<!-- ${filePath}: read error -->`);
        missing++;
      }
    }
    logger.info(`[skill:covestro-interview] context compiled (${source}): ${loaded} files loaded, ${missing} unavailable`);

    let context = sections.join('\n\n---\n\n');
    if (deps.contextMaxTokens) {
      const maxChars = deps.contextMaxTokens * CHARS_PER_TOKEN_ESTIMATE;
      if (context.length > maxChars) {
        logger.warn(`[skill:covestro-interview] context truncated: ${context.length} chars → ${maxChars} chars (~${deps.contextMaxTokens} tokens)`);
        context = context.slice(0, maxChars);
      }
    }
    cachedPrompt = template.replace(CONTEXT_PLACEHOLDER, context);
    return cachedPrompt;
  }

  return {
    async buildSystemPrompt(): Promise<string> {
      if (cachedPrompt) return cachedPrompt;
      if (building) return building;
      building = compile().finally(() => { building = null; });
      return building;
    },
  };
}
