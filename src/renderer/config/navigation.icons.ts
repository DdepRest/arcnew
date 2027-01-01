import type { Component } from 'vue';
import {
  Cpu,
  MessageSquare,
  LayoutGrid,
  Target,
  CheckSquare,
  Folder,
  Sliders,
  Bot,
  Brain,
  Wrench,
  Layers,
  Network,
  BookOpen,
  Terminal,
  LineChart,
  FlaskConical,
  Settings,
  Eye,
  FileAudio,
  ShieldCheck,
  History
} from 'lucide-vue-next';
import type { NavIconKey } from './navigation.registry';

export const NAVIGATION_ICONS: Record<NavIconKey, Component> = {
  core: Cpu,
  chat: MessageSquare,
  modules: LayoutGrid,
  objectives: Target,
  tasks: CheckSquare,
  files: Folder,
  orchestrator: Sliders,
  agents: Bot,
  memory: Brain,
  tools: Wrench,
  skills: Layers,
  architecture: Network,
  scenarios: BookOpen,
  commands: Terminal,
  observability: LineChart,
  sandbox: FlaskConical,
  settings: Settings,
  vision: Eye,
  transcription: FileAudio,
  qa: ShieldCheck,
  updates: History
};

export function getNavigationIcon(iconKey: NavIconKey): Component {
  return NAVIGATION_ICONS[iconKey] ?? Cpu;
}
