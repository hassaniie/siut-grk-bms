"use client";
import { BarChart, GaugeChart, LineChart } from "echarts/charts";
import { DataZoomComponent, GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { useView } from "@/state/view";

echarts.use([LineChart, BarChart, GaugeChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkAreaComponent, DataZoomComponent, CanvasRenderer]);

export const cssVar = (name: string) => (typeof window === "undefined" ? "transparent" : getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "transparent");

/** Theme-aware base styling so charts follow the HMI tokens in both themes. */
export function chartTheme() {
  const ink2 = cssVar("--ink-2"), ink3 = cssVar("--ink-3"), line = cssVar("--line"), panel = cssVar("--panel-2");
  return {
    textStyle: { color: ink2, fontFamily: "var(--font-geist-sans), ui-sans-serif", fontSize: 12 },
    grid: { left: 44, right: 16, top: 24, bottom: 26, containLabel: false },
    tooltip: { trigger: "axis" as const, backgroundColor: panel, borderColor: line, textStyle: { color: cssVar("--ink"), fontSize: 12 }, axisPointer: { lineStyle: { color: ink3 } } },
    axis: {
      axisLine: { lineStyle: { color: line } },
      axisTick: { show: false },
      axisLabel: { color: ink3, fontSize: 11 },
      splitLine: { lineStyle: { color: line, type: "dashed" as const } },
    },
    series: [cssVar("--ink"), cssVar("--accent"), cssVar("--warm"), cssVar("--cool"), cssVar("--p4"), cssVar("--fault"), cssVar("--ink-3")],
  };
}

export function EChart({ option, className = "", onClick }: { option: echarts.EChartsCoreOption; className?: string; onClick?: (p: unknown) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const theme = useView((s) => s.theme);
  useEffect(() => {
    if (!ref.current) return;
    chart.current = echarts.init(ref.current, undefined, { renderer: "canvas" });
    const ro = new ResizeObserver(() => chart.current?.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      chart.current?.dispose();
      chart.current = null;
    };
  }, []);
  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true, lazyUpdate: true });
  }, [option, theme]);
  useEffect(() => {
    if (!onClick || !chart.current) return;
    chart.current.on("click", onClick);
    return () => { chart.current?.off("click"); };
  }, [onClick]);
  return <div ref={ref} className={`h-full w-full ${className}`} />;
}
