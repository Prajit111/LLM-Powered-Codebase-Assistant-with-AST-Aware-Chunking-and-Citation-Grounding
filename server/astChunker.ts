import { parse } from '@babel/parser';
import type * as bt from '@babel/types';
import type { CodeChunk, RepoFile } from '../src/types.ts';

const MAX_AST_CLASS_TOKENS = 260;
const FIXED_CHUNK_MAX_CHARS = 780; // ~195 tokens
const FIXED_CHUNK_OVERLAP_LINES = 3;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.6));
}

function sliceLines(lines: string[], startLine: number, endLine: number): string {
  return lines.slice(Math.max(0, startLine - 1), endLine).join('\n');
}

function getNodeSpan(node: bt.Node, outerNode?: bt.Node): { startLine: number; endLine: number } {
  const commentSource = outerNode?.leadingComments?.length ? outerNode : node;
  const firstCommentLine = commentSource.leadingComments?.[0]?.loc?.start.line;
  const nodeStart = outerNode?.loc?.start.line ?? node.loc?.start.line ?? 1;
  const startLine = firstCommentLine ? Math.min(firstCommentLine, nodeStart) : nodeStart;
  const endLine = outerNode?.loc?.end.line ?? node.loc?.end.line ?? startLine;
  return { startLine, endLine };
}

function extractCalledIdentifiers(root: bt.Node): string[] {
  const names = new Set<string>();
  const seen = new Set<object>();

  function visit(val: unknown): void {
    if (!val || typeof val !== 'object') return;
    if (seen.has(val)) return;
    seen.add(val);

    if (Array.isArray(val)) {
      for (const item of val) visit(item);
      return;
    }

    const node = val as Record<string, unknown>;
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const callee = node.callee as Record<string, unknown> | undefined;
      if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
        names.add(callee.name);
      } else if (callee?.type === 'MemberExpression') {
        const prop = callee.property as Record<string, unknown> | undefined;
        if (prop?.type === 'Identifier' && typeof prop.name === 'string') {
          names.add(prop.name);
        }
      }
    }

    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'leadingComments' || key === 'trailingComments' || key === 'extra') {
        continue;
      }
      visit(node[key]);
    }
  }

  visit(root);
  return Array.from(names).slice(0, 20);
}

function unwrapExport(stmt: bt.Statement): { outer: bt.Statement; inner: bt.Node } {
  if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) {
    return { outer: stmt, inner: stmt.declaration };
  }
  if (stmt.type === 'ExportDefaultDeclaration' && stmt.declaration) {
    return { outer: stmt, inner: stmt.declaration };
  }
  return { outer: stmt, inner: stmt };
}

function chunkTypeScriptAst(file: RepoFile): CodeChunk[] {
  const chunks: CodeChunk[] = [];
  const lines = file.content.split('\n');

  let ast: bt.File;
  try {
    ast = parse(file.content, {
      sourceType: 'module',
      plugins: ['typescript', 'jsx', 'decorators-legacy'],
      errorRecovery: true,
    });
  } catch {
    return [
      {
        id: `${file.path}#ast#fallback#1`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'ast',
        nodeKind: 'SourceFile',
        symbolName: file.path,
        startLine: 1,
        endLine: file.lineCount,
        tokenCount: estimateTokens(file.content),
        isIntactBoundary: true,
        boundaryNote: 'Whole source file',
        content: file.content,
      },
    ];
  }

  const body = ast.program.body;
  const importNodes = body.filter((s): s is bt.ImportDeclaration => s.type === 'ImportDeclaration');

  let importsHeader = '';
  if (importNodes.length > 0) {
    const first = importNodes[0];
    const last = importNodes[importNodes.length - 1];
    const startLine = first.loc?.start.line ?? 1;
    const endLine = last.loc?.end.line ?? startLine;
    importsHeader = sliceLines(lines, startLine, endLine);

    chunks.push({
      id: `${file.path}#ast#imports`,
      filePath: file.path,
      sourceType: file.sourceType,
      strategy: 'ast',
      nodeKind: 'ImportBlock',
      symbolName: `imports (${importNodes.length})`,
      startLine,
      endLine,
      tokenCount: estimateTokens(importsHeader),
      isIntactBoundary: true,
      boundaryNote: `Coherent import header (${importNodes.length} module bindings)`,
      content: importsHeader,
    });
  }

  // Test files: walk describe / it / test blocks cleanly
  if (file.sourceType === 'test') {
    let testIndex = 0;

    const visitTestStatement = (stmt: bt.Statement, suiteName?: string): void => {
      if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'CallExpression') {
        const call = stmt.expression;
        const calleeName = call.callee.type === 'Identifier' ? call.callee.name : '';
        const firstArg = call.arguments[0];
        const label = firstArg?.type === 'StringLiteral' ? firstArg.value : 'anonymous';

        if (calleeName === 'describe') {
          const cb = call.arguments[1];
          if (
            cb &&
            (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression') &&
            cb.body.type === 'BlockStatement'
          ) {
            for (const innerStmt of cb.body.body) {
              visitTestStatement(innerStmt, label);
            }
            return;
          }
        }

        if (calleeName === 'it' || calleeName === 'test') {
          testIndex += 1;
          const span = getNodeSpan(stmt);
          const content = sliceLines(lines, span.startLine, span.endLine);
          chunks.push({
            id: `${file.path}#ast#test#${testIndex}`,
            filePath: file.path,
            sourceType: file.sourceType,
            strategy: 'ast',
            nodeKind: 'TestCase',
            symbolName: label,
            parentSymbol: suiteName,
            startLine: span.startLine,
            endLine: span.endLine,
            tokenCount: estimateTokens(content),
            importsHeader: importsHeader || undefined,
            calls: extractCalledIdentifiers(stmt),
            isIntactBoundary: true,
            boundaryNote: suiteName
              ? `Intact test block inside "${suiteName}" with attached imports`
              : 'Intact test case block',
            content,
          });
          return;
        }
      }

      if (stmt.type === 'VariableDeclaration') {
        const span = getNodeSpan(stmt);
        const firstDecl = stmt.declarations[0];
        const declName = firstDecl?.id.type === 'Identifier' ? firstDecl.id.name : 'fixture';
        const content = sliceLines(lines, span.startLine, span.endLine);
        chunks.push({
          id: `${file.path}#ast#fixture#${declName}`,
          filePath: file.path,
          sourceType: file.sourceType,
          strategy: 'ast',
          nodeKind: 'TestFixture',
          symbolName: declName,
          startLine: span.startLine,
          endLine: span.endLine,
          tokenCount: estimateTokens(content),
          importsHeader: importsHeader || undefined,
          isIntactBoundary: true,
          boundaryNote: 'Shared test fixture declaration',
          content,
        });
      }
    };

    for (const stmt of body) {
      if (stmt.type === 'ImportDeclaration') continue;
      visitTestStatement(stmt);
    }
    return chunks;
  }

  // Standard source files
  let stmtCounter = 0;
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') continue;
    stmtCounter += 1;

    const { outer, inner } = unwrapExport(stmt);
    const span = getNodeSpan(inner, outer);
    const fullBody = sliceLines(lines, span.startLine, span.endLine);
    const fullTokens = estimateTokens(fullBody);

    if (inner.type === 'ClassDeclaration') {
      const className = inner.id?.name ?? `AnonymousClass_${stmtCounter}`;
      if (fullTokens <= MAX_AST_CLASS_TOKENS) {
        chunks.push({
          id: `${file.path}#ast#class#${className}`,
          filePath: file.path,
          sourceType: file.sourceType,
          strategy: 'ast',
          nodeKind: 'ClassDeclaration',
          symbolName: className,
          startLine: span.startLine,
          endLine: span.endLine,
          tokenCount: fullTokens,
          importsHeader: importsHeader || undefined,
          calls: extractCalledIdentifiers(inner),
          isIntactBoundary: true,
          boundaryNote: `Complete class ${className} preserved with imports context`,
          content: fullBody,
        });
      } else {
        const classBody = inner.body.body;
        const firstMethod = classBody.find((m) => m.type === 'ClassMethod');
        const headerEndLine = firstMethod?.loc?.start.line
          ? firstMethod.loc.start.line - 1
          : span.endLine;

        if (headerEndLine >= span.startLine) {
          const headerContent = sliceLines(lines, span.startLine, headerEndLine);
          chunks.push({
            id: `${file.path}#ast#class#${className}#header`,
            filePath: file.path,
            sourceType: file.sourceType,
            strategy: 'ast',
            nodeKind: 'ClassHeader',
            symbolName: `${className} (fields & signature)`,
            parentSymbol: className,
            startLine: span.startLine,
            endLine: headerEndLine,
            tokenCount: estimateTokens(headerContent),
            importsHeader: importsHeader || undefined,
            isIntactBoundary: true,
            boundaryNote: `Class signature and fields of ${className}`,
            content: headerContent,
          });
        }

        for (const member of classBody) {
          if (member.type === 'ClassMethod') {
            const mSpan = getNodeSpan(member);
            const mName =
              member.key.type === 'Identifier'
                ? member.key.name
                : member.key.type === 'StringLiteral'
                  ? member.key.value
                  : 'method';
            const mContent = sliceLines(lines, mSpan.startLine, mSpan.endLine);
            chunks.push({
              id: `${file.path}#ast#method#${className}.${mName}`,
              filePath: file.path,
              sourceType: file.sourceType,
              strategy: 'ast',
              nodeKind: member.kind === 'constructor' ? 'Constructor' : 'MethodDeclaration',
              symbolName: `${className}.${mName}`,
              parentSymbol: className,
              startLine: mSpan.startLine,
              endLine: mSpan.endLine,
              tokenCount: estimateTokens(mContent),
              importsHeader: importsHeader || undefined,
              calls: extractCalledIdentifiers(member),
              isIntactBoundary: true,
              boundaryNote: `Coherent method ${className}.${mName} with class & import context`,
              content: mContent,
            });
          }
        }
      }
      continue;
    }

    if (inner.type === 'FunctionDeclaration') {
      const fnName = inner.id?.name ?? `fn_${stmtCounter}`;
      chunks.push({
        id: `${file.path}#ast#fn#${fnName}`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'ast',
        nodeKind: 'FunctionDeclaration',
        symbolName: fnName,
        startLine: span.startLine,
        endLine: span.endLine,
        tokenCount: fullTokens,
        importsHeader: importsHeader || undefined,
        calls: extractCalledIdentifiers(inner),
        isIntactBoundary: true,
        boundaryNote: `Intact function ${fnName} with JSDoc and import header`,
        content: fullBody,
      });
      continue;
    }

    if (
      inner.type === 'TSInterfaceDeclaration' ||
      inner.type === 'TSTypeAliasDeclaration' ||
      inner.type === 'TSEnumDeclaration'
    ) {
      const typeName = inner.id.name;
      chunks.push({
        id: `${file.path}#ast#type#${typeName}`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'ast',
        nodeKind:
          inner.type === 'TSInterfaceDeclaration'
            ? 'InterfaceDeclaration'
            : inner.type === 'TSEnumDeclaration'
              ? 'EnumDeclaration'
              : 'TypeAliasDeclaration',
        symbolName: typeName,
        startLine: span.startLine,
        endLine: span.endLine,
        tokenCount: fullTokens,
        importsHeader: importsHeader || undefined,
        isIntactBoundary: true,
        boundaryNote: `Complete type contract ${typeName}`,
        content: fullBody,
      });
      continue;
    }

    if (inner.type === 'VariableDeclaration') {
      const firstDecl = inner.declarations[0];
      const declName =
        firstDecl?.id.type === 'Identifier' ? firstDecl.id.name : `var_${stmtCounter}`;
      chunks.push({
        id: `${file.path}#ast#const#${declName}`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'ast',
        nodeKind: 'VariableDeclaration',
        symbolName: declName,
        startLine: span.startLine,
        endLine: span.endLine,
        tokenCount: fullTokens,
        importsHeader: importsHeader || undefined,
        calls: extractCalledIdentifiers(inner),
        isIntactBoundary: true,
        boundaryNote: `Top-level declaration ${declName}`,
        content: fullBody,
      });
      continue;
    }

    chunks.push({
      id: `${file.path}#ast#stmt#${stmtCounter}`,
      filePath: file.path,
      sourceType: file.sourceType,
      strategy: 'ast',
      nodeKind: inner.type,
      symbolName: `statement_${stmtCounter}`,
      startLine: span.startLine,
      endLine: span.endLine,
      tokenCount: fullTokens,
      importsHeader: importsHeader || undefined,
      isIntactBoundary: true,
      boundaryNote: 'Complete top-level AST statement',
      content: fullBody,
    });
  }

  return chunks;
}

function chunkMarkdownStructural(file: RepoFile): CodeChunk[] {
  const lines = file.content.split('\n');
  const chunks: CodeChunk[] = [];
  let currentHeading = file.path;
  let parentHeading: string | undefined;
  let sectionStart = 1;
  let inCodeFence = false;
  let sectionIdx = 0;

  const flush = (endLine: number): void => {
    if (endLine < sectionStart) return;
    const text = sliceLines(lines, sectionStart, endLine).trim();
    if (!text) return;
    sectionIdx += 1;
    chunks.push({
      id: `${file.path}#ast#md#${sectionIdx}`,
      filePath: file.path,
      sourceType: file.sourceType,
      strategy: 'ast',
      nodeKind: 'MarkdownSection',
      symbolName: currentHeading,
      parentSymbol: parentHeading,
      startLine: sectionStart,
      endLine,
      tokenCount: estimateTokens(text),
      isIntactBoundary: true,
      boundaryNote: 'Heading-aligned documentation section (code fences preserved)',
      content: sliceLines(lines, sectionStart, endLine),
    });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trimStart().startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (!inCodeFence && /^#{1,3}\s+/.test(line)) {
      if (i > 0 && sectionStart <= i) {
        flush(i);
      }
      const headingText = line.replace(/^#{1,3}\s+/, '').trim();
      if (line.startsWith('# ')) {
        parentHeading = headingText;
      }
      currentHeading = headingText;
      sectionStart = i + 1;
    }
  }
  flush(lines.length);
  return chunks;
}

function chunkLogEvents(file: RepoFile): CodeChunk[] {
  const lines = file.content.split('\n');
  const chunks: CodeChunk[] = [];

  interface LogEntry {
    startLine: number;
    endLine: number;
    text: string;
    isError: boolean;
  }

  const entries: LogEntry[] = [];
  const tsPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (tsPattern.test(line) || entries.length === 0) {
      entries.push({
        startLine: i + 1,
        endLine: i + 1,
        text: line,
        isError: /\b(ERROR|FATAL|Exception|Mismatch|WARN)\b/.test(line),
      });
    } else {
      const prev = entries[entries.length - 1];
      prev.endLine = i + 1;
      prev.text += `\n${line}`;
      if (/^\s+at\s+/.test(line)) {
        prev.isError = true;
      }
    }
  }

  let groupStart = 0;
  let groupIdx = 0;
  while (groupStart < entries.length) {
    let groupEnd = groupStart;
    let combined = entries[groupStart].text;
    while (groupEnd + 1 < entries.length) {
      const candidate = `${combined}\n${entries[groupEnd + 1].text}`;
      if (estimateTokens(candidate) > 190) break;
      groupEnd += 1;
      combined = candidate;
    }
    groupIdx += 1;
    const first = entries[groupStart];
    const last = entries[groupEnd];
    const label = first.isError ? `Incident Window ${groupIdx}` : `Log Segment ${groupIdx}`;
    chunks.push({
      id: `${file.path}#ast#log#${groupIdx}`,
      filePath: file.path,
      sourceType: file.sourceType,
      strategy: 'ast',
      nodeKind: 'LogStackGroup',
      symbolName: label,
      startLine: first.startLine,
      endLine: last.endLine,
      tokenCount: estimateTokens(combined),
      isIntactBoundary: true,
      boundaryNote: 'Stack-trace-aware log group (no split frames)',
      content: combined,
    });
    groupStart = groupEnd + 1;
  }

  return chunks;
}

export function buildAstChunks(files: RepoFile[]): CodeChunk[] {
  const all: CodeChunk[] = [];
  for (const file of files) {
    if (file.language === 'typescript') {
      all.push(...chunkTypeScriptAst(file));
    } else if (file.language === 'markdown') {
      all.push(...chunkMarkdownStructural(file));
    } else if (file.language === 'log') {
      all.push(...chunkLogEvents(file));
    } else {
      all.push({
        id: `${file.path}#ast#raw#1`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'ast',
        nodeKind: 'Document',
        symbolName: file.path,
        startLine: 1,
        endLine: file.lineCount,
        tokenCount: estimateTokens(file.content),
        isIntactBoundary: true,
        boundaryNote: 'Whole structured file',
        content: file.content,
      });
    }
  }
  return all;
}

export function buildFixedChunks(files: RepoFile[], astChunksReference: CodeChunk[]): CodeChunk[] {
  const fixed: CodeChunk[] = [];

  for (const file of files) {
    const lines = file.content.split('\n');
    const astForFile = astChunksReference.filter(
      (c) => c.filePath === file.path && c.nodeKind !== 'ImportBlock',
    );
    const hasImports = astChunksReference.some(
      (c) => c.filePath === file.path && c.nodeKind === 'ImportBlock',
    );

    let lineIdx = 0;
    let windowIdx = 0;

    while (lineIdx < lines.length) {
      windowIdx += 1;
      const startLine = lineIdx + 1;
      let charCount = 0;
      let endIdx = lineIdx;

      while (endIdx < lines.length) {
        const nextLen = lines[endIdx].length + 1;
        if (endIdx > lineIdx && charCount + nextLen > FIXED_CHUNK_MAX_CHARS) {
          break;
        }
        charCount += nextLen;
        endIdx += 1;
      }

      const endLine = endIdx;
      const content = sliceLines(lines, startLine, endLine);

      const brokenSymbols: string[] = [];
      for (const astNode of astForFile) {
        const startsMidNode = startLine > astNode.startLine && startLine <= astNode.endLine;
        const endsMidNode = endLine >= astNode.startLine && endLine < astNode.endLine;
        if (startsMidNode || endsMidNode) {
          brokenSymbols.push(astNode.symbolName);
        }
      }

      const detachedImports = hasImports && startLine > 3;
      const isIntact = brokenSymbols.length === 0 && !detachedImports;
      const issues: string[] = [];
      if (brokenSymbols.length > 0) {
        issues.push(`Splits ${brokenSymbols.slice(0, 2).join(', ')}`);
      }
      if (detachedImports) {
        issues.push('Detached from imports');
      }

      fixed.push({
        id: `${file.path}#fixed#${windowIdx}`,
        filePath: file.path,
        sourceType: file.sourceType,
        strategy: 'fixed',
        nodeKind: 'FixedWindow',
        symbolName: `Window ${windowIdx} (L${startLine}–${endLine})`,
        startLine,
        endLine,
        tokenCount: estimateTokens(content),
        isIntactBoundary: isIntact,
        boundaryNote: isIntact
          ? 'Happened to align with file boundary'
          : issues.join(' · '),
        content,
      });

      if (endIdx >= lines.length) break;
      const step = Math.max(1, endIdx - lineIdx - FIXED_CHUNK_OVERLAP_LINES);
      lineIdx += step;
    }
  }

  return fixed;
}
