import React from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  FileSearch,
  MinusCircle,
  ShieldCheck,
  TerminalSquare,
} from 'lucide-react';
import type { AgentTraceStep, AssistantResponse, ContextLedgerEntry } from '../types.ts';

interface AgentTraceViewProps {
  response: AssistantResponse | null;
  onJumpToLine: (filePath: string, startLine: number, endLine: number) => void;
}

function getPhaseIcon(phase: AgentTraceStep['phase']) {
  switch (phase) {
    case 'retrieval_plan':
      return <Cpu className="w-4 h-4 text-slate-600 shrink-0" />;
    case 'tool_call':
      return <TerminalSquare className="w-4 h-4 text-blue-600 shrink-0" />;
    case 'tool_result':
      return <FileSearch className="w-4 h-4 text-slate-700 shrink-0" />;
    case 'budget_allocation':
      return <Database className="w-4 h-4 text-amber-700 shrink-0" />;
    case 'synthesis':
      return <Activity className="w-4 h-4 text-blue-700 shrink-0" />;
    case 'citation_verification':
      return <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />;
  }
}

export const AgentTraceView: React.FC<AgentTraceViewProps> = ({ response, onJumpToLine }) => {
  if (!response) {
    return (
      <div className="h-full bg-white border border-slate-200 rounded-lg flex flex-col items-center justify-center p-10 text-center">
        <Activity className="w-8 h-8 text-slate-300 mb-3" />
        <h3 className="text-sm font-semibold text-slate-900">No agent execution trace yet</h3>
        <p className="text-xs text-slate-500 mt-1 max-w-md">
          Ask a question in the Assistant tab or run an Evaluation benchmark to inspect every tool call, context budget decision, and citation audit.
        </p>
      </div>
    );
  }

  const { budgetSummary, trace, contextLedger } = response;
  const utilizationPct = Math.min(
    100,
    Math.round((budgetSummary.tokensUsedInContext / Math.max(1, budgetSummary.totalBudget)) * 100),
  );

  return (
    <div className="h-full flex flex-col gap-4 min-h-0 overflow-auto pr-1">
      {/* Top Metric Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Context Budget Used</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
            {budgetSummary.tokensUsedInContext.toLocaleString()}{' '}
            <span className="text-xs font-normal text-slate-500">
              / {budgetSummary.totalBudget.toLocaleString()} tokens ({utilizationPct}%)
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Chunk Funnel (Ret → Adm → Cited)</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
            {budgetSummary.chunksRetrieved} → {budgetSummary.chunksAdmitted} →{' '}
            <span className="text-emerald-700">{budgetSummary.chunksCited}</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Actual Model Token Usage</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
            {budgetSummary.promptTokensActual.toLocaleString()} in{' '}
            <span className="text-slate-400">·</span>{' '}
            {budgetSummary.outputTokensActual.toLocaleString()} out
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">End-to-End Trace Latency</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
            {(response.durationMs / 1000).toFixed(2)}s{' '}
            <span className="text-xs font-normal text-slate-500">({trace.length} steps)</span>
          </div>
        </div>
      </div>

      {/* Main Grid: Trace Timeline + Context Ledger */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 flex-1 min-h-0">
        {/* Agent Decision & Tool Call Timeline */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg flex flex-col min-h-[380px] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between shrink-0">
            <h3 className="text-sm font-semibold text-slate-900">Agent Decision &amp; Tool Timeline</h3>
            <span className="text-xs text-slate-500 tabular-nums">{trace.length} events</span>
          </div>

          <div className="flex-1 overflow-auto divide-y divide-slate-100">
            {trace.map((step) => (
              <div key={step.stepIndex} className="px-4 py-3 hover:bg-slate-50/60 transition-colors">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    {getPhaseIcon(step.phase)}
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {step.stepIndex}. {step.title}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                    +{step.timestampMs}ms ({step.durationMs}ms)
                  </div>
                </div>

                <p className="mt-1.5 text-xs text-slate-600 font-mono break-words leading-relaxed">
                  {step.detail}
                </p>

                {step.tokensDelta !== undefined && step.tokensDelta !== 0 && (
                  <div className="mt-1 text-[11px] font-mono text-blue-700 tabular-nums">
                    +{step.tokensDelta} context tokens allocated
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Context Window Ledger Table */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg flex flex-col min-h-[380px] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between shrink-0">
            <h3 className="text-sm font-semibold text-slate-900">
              Context Chunk Ledger (Retrieved vs. Cited)
            </h3>
            <span className="text-xs text-slate-500 tabular-nums">
              {contextLedger.length} chunks tracked
            </span>
          </div>

          <div className="flex-1 overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th className="py-2.5 px-3">Chunk / Symbol</th>
                  <th className="py-2.5 px-3">Source</th>
                  <th className="py-2.5 px-3 text-right">Score</th>
                  <th className="py-2.5 px-3 text-right">Tokens</th>
                  <th className="py-2.5 px-3">Admission</th>
                  <th className="py-2.5 px-3">Cited</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {contextLedger.map((entry: ContextLedgerEntry) => (
                  <tr
                    key={entry.chunkId}
                    onClick={() => onJumpToLine(entry.filePath, entry.startLine, entry.endLine)}
                    className="hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    <td className="py-2.5 px-3 max-w-[240px]">
                      <div className="font-mono font-medium text-slate-900 truncate">
                        {entry.symbolName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 truncate tabular-nums">
                        {entry.filePath}:{entry.startLine}–{entry.endLine}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 capitalize text-slate-600">{entry.sourceType}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {entry.relevanceScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {entry.tokenCount}
                    </td>
                    <td className="py-2.5 px-3">
                      {entry.status === 'admitted' ? (
                        <span className="text-emerald-700 font-medium">Admitted</span>
                      ) : entry.status === 'evicted_budget' ? (
                        <span className="text-amber-700 font-medium" title={entry.reason}>
                          Evicted
                        </span>
                      ) : (
                        <span className="text-slate-500" title={entry.reason}>
                          Filtered
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      {entry.wasCited ? (
                        <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Cited
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-slate-400">
                          <MinusCircle className="w-3.5 h-3.5" />
                          Unused
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
