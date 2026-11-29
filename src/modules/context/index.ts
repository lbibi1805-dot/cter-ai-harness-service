import * as crypto from 'crypto';
import { logger } from '../../shared/logging/logger';
import { PromptCacheLayout } from '../ai/domain/enums/promptLayout.enums';
import { ContextJobs } from './application/contextJobs.service';
import { ConversationTurnService } from './application/conversationTurn.service';
import { ContextReplayService } from './application/contextReplay.service';
import { CodeTurnService } from './application/codeTurn.service';
import { C4ConversationRecorderAdapter } from './application/c4ConversationRecorder';
import { AiInvocationAuxModel } from './infrastructure/aiAuxModel.adapter';
import type { ContextConfig, ContextDeps, ContextModule } from './interfaces/contextModule.interface';

export type { ContextConfig, ContextDeps, ContextModule } from './interfaces/contextModule.interface';

/** sha256 prefix of the static system prompt: stable across requests = cacheable prefix. */
export function promptVersionOf(systemPrompt: string): string {
  return crypto.createHash('sha256').update(systemPrompt).digest('hex').slice(0, 12);
}

/**
 * The static layer ① the answering model actually gets: the registry composition as is, in both layouts
 * (12/11 02 Bước 2: the code appends no rule text). `layout` is kept for callers.
 */
export function staticPrefixOf(systemPrompt: string, _layout?: PromptCacheLayout): string {
  return systemPrompt;
}

/** Context engineering for the API path: Context Assembler, artifact resolver, artifact memory, auto-compact. */
export function createContextModule(config: ContextConfig, deps: ContextDeps): ContextModule {
  const aux = deps.auxModel !== undefined
    ? deps.auxModel
    : deps.isProviderConfigured(config.aux.provider) ? new AiInvocationAuxModel(deps.invocation, config.aux.provider, config.aux.model) : null;
  if (!aux) logger.info(`[context] aux model ${config.aux.provider}/${config.aux.model} not configured — no captions/OCR/auto-compact (history is truncated instead)`);
  const promptVersion = promptVersionOf(staticPrefixOf(config.systemPrompt, config.settings.promptLayout));
  const { resolver } = config.settings;
  logger.info(`[context] prompt layout ${config.settings.promptLayout}, prefix hash ${promptVersion}, artifact resolver ${resolver.mode}${deps.auxResolver ? ' (aux resolver on)' : ''}${aux ? `, aux model ${aux.name}` : ''}`);
  const jobs = new ContextJobs(aux, deps.store, config.settings, config.timeouts);
  const code = new CodeTurnService(config.settings.code, deps.codePrompts ?? null);
  const turns = new ConversationTurnService(deps.store, deps.conversations, jobs, config.settings, promptVersion, config.timeouts, deps.auxResolver ?? null, code);
  const { ledger, reply } = config.settings;
  logger.info(`[context] fact ledger ${ledger.enabled ? `on (${ledger.trigger})` : 'off'}, reply mode ${reply.enabled ? `on (depth ${reply.maxDepth})` : 'off'}, manifest ${config.settings.manifestEnabled ? 'on' : 'off'}, code workspace ${config.settings.code.enabled ? `on${deps.codePrompts ? '' : ' (no code skills: prompt registry off)'}` : 'off'}`);
  const replay = new ContextReplayService(deps.store, config.settings, promptVersion, code);
  return { turns, jobs, promptVersion, replay, c4Recorder: new C4ConversationRecorderAdapter(turns) };
}

export { ConversationTurnService } from './application/conversationTurn.service';
export { C4ConversationRecorderAdapter, summarize as summarizeC4Run } from './application/c4ConversationRecorder';
export { ContextJobs, parseImageNote } from './application/contextJobs.service';
export { ContextReplayService } from './application/contextReplay.service';
export { CodeTurnService } from './application/codeTurn.service';
export { CodeWorkspaceSession } from './application/codeWorkspaceSession';
export { createCodeTools } from './infrastructure/agentTools/codeTools';
export * from './domain/contextAssembler';
export {
  extractSignals,
  hasStrongSignal,
  entityMatch,
  scoreCandidates,
  resolveArtifacts,
  resolveArtifactsWithAux,
  auxResolveRequest,
  toResolvedRefs,
} from './domain/artifactResolver';
export { artifactAlias, artifactLabel, displayLabel, inferVersion, levelsOf, ownerOf, specLevels, systemNameOf, elementNames } from './domain/artifactMetadata';
export { isDesignQuestion, isDesignAnswer, heuristicDesignNote, parseDesignNote } from './domain/designNote';
export {
  DEFAULT_CONTEXT_SETTINGS, DEFAULT_PINNED_KINDS, DEFAULT_HOT_WINDOW_TURNS, DEFAULT_MAX_PROMPT_IMAGES, DEFAULT_REPLY_SETTINGS, HOT_WINDOW_MAX_IMAGES_PER_TURN, turnLabel,
} from './domain/constants/context.constants';
export { DEFAULT_LEDGER_SETTINGS } from './domain/constants/factLedger.constants';
export {
  activeFacts, applyLedgerOps, changedFacts, emptyLedger, ensureLedgerConsistency, hasChangeCue, ledgerAsOf, parseLedger, parseLedgerOps,
  pendingLedgerTurns, renderConversationState,
} from './domain/factLedger';
export { buildReplyChain } from './domain/replyChain';
export {
  applyPatch, bracketsBalanced, commitWorkspace, contentHash, currentContents, emptyWorkspace, hintLevelOf, isEmptyWorkspace, languageOf, normalizePath,
  outlineOf, parseWorkspace, purposeOf, renderWorkspace, selectFocus,
} from './domain/codeWorkspace';
export {
  answerChanges, chatIntentOf, intakeChanges, intakeQuestion, parseCodeBlocks, parseWorkspaceCommand, patchesOf, reportedErrors, stackFactsOf, withCodeRefs,
} from './domain/codeIntake';
export { DEFAULT_CODE_SETTINGS } from './domain/constants/codeWorkspace.constants';
export { buildContextManifest, manifestLogLine, promptFingerprint } from './domain/contextManifest';
export { DEFAULT_RESOLVER_SETTINGS, RESOLVER_WEIGHTS } from './domain/constants/artifactResolver.constants';
export {
  ArtifactResolverMode, ArtifactPart, ArtifactToolName, ContextLayer, FactKind, FactSource, FactStatus, LedgerOpType, LedgerTrigger, TemporalCue,
  AttemptResult, BugStatus, ChatIntent, CodeOrigin, HintLevel, PatchRejection, PlanStepStatus, WorkspaceChangeType, WorkspaceCommand,
} from './domain/enums/context.enums';
export { ContextMode } from '../conversation-store';
export type { ContextSettings, AssembledContext, ImageNote, DesignNoteData, HotWindowSlot } from './domain/interfaces/context.interface';
export type { ConversationLedger, LedgerFact, LedgerOp, LedgerSettings, LedgerTurnInput, LedgerTurnRef } from './domain/interfaces/factLedger.interface';
export type { ReplyChainResult, ReplySettings } from './domain/interfaces/replyChain.interface';
export type { ContextManifest, ManifestLayer } from './domain/interfaces/contextManifest.interface';
export type {
  CodeBlock, CodeIntake, CodeSettings, CodeWorkspace, NewCodeFile, PatchOutcome, RenderedWorkspace, WorkspaceBug, WorkspaceChange, WorkspaceCommit,
  WorkspaceFile, WorkspaceFileContent,
} from './domain/interfaces/codeWorkspace.interface';
export type { ContextReplayReport } from './application/interfaces/contextReplay.interface';
export type { CodePromptSource, CodeTurnPlan, CodeTurnCommit } from './application/interfaces/codeTurn.interface';
export type {
  AuxResolver,
  AuxResolveRequest,
  AuxResolveReply,
  AuxRegistryEntry,
  ReferenceSignals,
  ResolveInput,
  ResolveResult,
  ResolverSettings,
  ScoredCandidate,
  ScoreBreakdown,
} from './domain/interfaces/artifactResolver.interface';
export type { AuxModel, AuxCall } from './domain/interfaces/auxModel.port';
export type { AuxTimeouts, DesignNoteJob, LedgerJobInput } from './application/interfaces/contextJobs.interface';
export type { RecordedArtifact, TurnRecordInput } from './application/interfaces/conversationTurn.interface';
export { createArtifactTools, ListArtifactsTool, GetArtifactTool, type ArtifactSnapshotProvider } from './infrastructure/agentTools/artifactTools';
export { containsWord, hasDiacritics, maskCompounds, normalizeText, stripDiacritics, tokenize } from './domain/helpers/textMatch.helper';
