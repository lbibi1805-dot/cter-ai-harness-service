import type { CodeWorkspace, NewCodeFile, WorkspaceFileContent } from '../../domain/interfaces/codeWorkspace.interface';

/** Contents after a commit: the new versions' text replaces the old one (what the prompt and the tools see). */
export function withNewFiles(ws: CodeWorkspace, before: readonly WorkspaceFileContent[], files: readonly NewCodeFile[]): WorkspaceFileContent[] {
  return ws.files.flatMap((file) => {
    const code = files.find((f) => f.artifactId === file.artifactId)?.code ?? before.find((c) => c.file.path === file.path)?.code;
    return code === undefined ? [] : [{ file, code }];
  });
}
