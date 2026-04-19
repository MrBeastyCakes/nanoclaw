import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'ws_service.dart';

class SwarmPage extends StatelessWidget {
  const SwarmPage({super.key});

  @override
  Widget build(BuildContext context) {
    final ws = context.watch<WsService>();
    final orchMessages = ws.messages.where((m) => !m.isFromMe).toList();

    return Scaffold(
      backgroundColor: Theme.of(context).colorScheme.surface,
      appBar: AppBar(
        backgroundColor: Theme.of(context).colorScheme.surfaceContainer,
        elevation: 0,
        title: Row(
          children: [
            Icon(Icons.hub_outlined,
                color: Theme.of(context).colorScheme.primary, size: 20),
            const SizedBox(width: 8),
            const Text('Swarm',
                style: TextStyle(fontWeight: FontWeight.w600, fontSize: 18)),
          ],
        ),
        actions: [
          IconButton(
            icon: const Icon(Icons.model_training_outlined),
            tooltip: 'Fetch available models',
            onPressed: () => context.read<WsService>().requestModels(),
          ),
        ],
      ),
      body: Column(
        children: [
          _OrchestratorPanel(
            messages: orchMessages,
            isThinking: ws.isThinking,
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(
                    child: _SpecialistPanel(
                      specialist: ws.specialist1,
                      slotLabel: 'Specialist 1',
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: _SpecialistPanel(
                      specialist: ws.specialist2,
                      slotLabel: 'Specialist 2',
                    ),
                  ),
                ],
              ),
            ),
          ),
          _TimelineFeed(events: ws.swarmTimeline),
        ],
      ),
    );
  }
}

// ─── Orchestrator panel ───────────────────────────────────────────────────────

class _OrchestratorPanel extends StatelessWidget {
  final List<ChatMessage> messages;
  final bool isThinking;

  const _OrchestratorPanel({
    required this.messages,
    required this.isThinking,
  });

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final latest = messages.isNotEmpty ? messages.last : null;

    return Container(
      width: double.infinity,
      constraints: const BoxConstraints(minHeight: 88, maxHeight: 160),
      margin: const EdgeInsets.all(8),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: cs.primaryContainer.withOpacity(0.25),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: cs.primary.withOpacity(0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              _Chip(label: 'Orchestrator', color: cs.primary),
              const SizedBox(width: 8),
              Text(
                'glm-5.1:cloud',
                style: TextStyle(
                    fontSize: 11, color: cs.onSurface.withOpacity(0.45)),
              ),
              if (isThinking) ...[
                const SizedBox(width: 8),
                SizedBox(
                  width: 13,
                  height: 13,
                  child: CircularProgressIndicator(
                      strokeWidth: 2, color: cs.primary),
                ),
              ],
            ],
          ),
          const SizedBox(height: 8),
          Flexible(
            child: Text(
              latest?.text ??
                  (isThinking ? 'Thinking…' : 'Waiting for a task…'),
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 13,
                height: 1.4,
                color: cs.onSurface.withOpacity(latest != null ? 0.9 : 0.4),
                fontStyle:
                    latest == null ? FontStyle.italic : FontStyle.normal,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ─── Specialist panel ─────────────────────────────────────────────────────────

class _SpecialistPanel extends StatefulWidget {
  final SwarmSpecialist? specialist;
  final String slotLabel;

  const _SpecialistPanel({required this.specialist, required this.slotLabel});

  @override
  State<_SpecialistPanel> createState() => _SpecialistPanelState();
}

class _SpecialistPanelState extends State<_SpecialistPanel>
    with SingleTickerProviderStateMixin {
  late AnimationController _pulse;

  @override
  void initState() {
    super.initState();
    _pulse = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 900),
    );
    if (widget.specialist?.isActive == true) _pulse.repeat(reverse: true);
  }

  @override
  void didUpdateWidget(_SpecialistPanel old) {
    super.didUpdateWidget(old);
    final active = widget.specialist?.isActive == true;
    final wasActive = old.specialist?.isActive == true;
    if (active && !wasActive) {
      _pulse.repeat(reverse: true);
    } else if (!active && wasActive) {
      _pulse
        ..stop()
        ..animateTo(0);
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final spec = widget.specialist;
    final isActive = spec?.isActive == true;
    final isWaiting = spec == null;

    return AnimatedBuilder(
      animation: _pulse,
      builder: (context, child) {
        final glowOpacity = isActive ? 0.08 + _pulse.value * 0.14 : 0.0;
        return AnimatedContainer(
          duration: const Duration(milliseconds: 300),
          decoration: BoxDecoration(
            color: isWaiting
                ? cs.surfaceContainerLowest
                : isActive
                    ? cs.secondaryContainer.withOpacity(0.55)
                    : cs.surfaceContainerHigh,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: isWaiting
                  ? cs.outline.withOpacity(0.18)
                  : isActive
                      ? cs.secondary.withOpacity(0.55)
                      : cs.outline.withOpacity(0.28),
            ),
            boxShadow: isActive
                ? [
                    BoxShadow(
                      color: cs.secondary.withOpacity(glowOpacity),
                      blurRadius: 14,
                      spreadRadius: 3,
                    ),
                  ]
                : null,
          ),
          padding: const EdgeInsets.all(12),
          child: child,
        );
      },
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 300),
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: isWaiting
                      ? Theme.of(context)
                          .colorScheme
                          .onSurface
                          .withOpacity(0.18)
                      : isActive
                          ? Theme.of(context).colorScheme.secondary
                          : const Color(0xFF4CAF50),
                ),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  spec?.model ?? widget.slotLabel,
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: isWaiting
                        ? Theme.of(context)
                            .colorScheme
                            .onSurface
                            .withOpacity(0.3)
                        : Theme.of(context).colorScheme.onSurface,
                  ),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Expanded(
            child: Text(
              isWaiting
                  ? 'waiting…'
                  : isActive
                      ? 'consulting…'
                      : spec!.preview.isNotEmpty
                          ? spec.preview
                          : 'done',
              style: TextStyle(
                fontSize: 12,
                height: 1.4,
                color: isWaiting
                    ? Theme.of(context)
                        .colorScheme
                        .onSurface
                        .withOpacity(0.2)
                    : Theme.of(context)
                        .colorScheme
                        .onSurface
                        .withOpacity(0.75),
                fontStyle: (isWaiting || isActive)
                    ? FontStyle.italic
                    : FontStyle.normal,
              ),
              maxLines: 8,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    );
  }
}

// ─── Timeline feed ────────────────────────────────────────────────────────────

class _TimelineFeed extends StatelessWidget {
  final List<SwarmTimelineEvent> events;
  const _TimelineFeed({required this.events});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      height: 116,
      decoration: BoxDecoration(
        color: cs.surfaceContainer,
        border: Border(top: BorderSide(color: cs.outline.withOpacity(0.12))),
      ),
      child: events.isEmpty
          ? Center(
              child: Text(
                'Swarm activity will appear here',
                style: TextStyle(
                    fontSize: 12, color: cs.onSurface.withOpacity(0.28)),
              ),
            )
          : ListView.builder(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              reverse: true,
              itemCount: events.length,
              itemBuilder: (context, i) =>
                  _TimelineItem(event: events[events.length - 1 - i]),
            ),
    );
  }
}

class _TimelineItem extends StatelessWidget {
  final SwarmTimelineEvent event;
  const _TimelineItem({required this.event});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final isStart = event.event == 'specialist_start';
    final color = isStart ? cs.secondary : const Color(0xFF4CAF50);
    final icon = isStart ? Icons.arrow_forward_rounded : Icons.check_rounded;

    return Padding(
      padding: const EdgeInsets.only(bottom: 5),
      child: Row(
        children: [
          Icon(icon, size: 13, color: color),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              isStart
                  ? '${event.model} recruited'
                  : '${event.model}: ${event.preview?.isNotEmpty == true ? event.preview! : "done"}',
              style: TextStyle(
                  fontSize: 11, color: cs.onSurface.withOpacity(0.72)),
              overflow: TextOverflow.ellipsis,
            ),
          ),
          Text(
            _fmt(event.timestamp),
            style: TextStyle(
                fontSize: 10, color: cs.onSurface.withOpacity(0.38)),
          ),
        ],
      ),
    );
  }

  String _fmt(DateTime dt) {
    final h = dt.hour.toString().padLeft(2, '0');
    final m = dt.minute.toString().padLeft(2, '0');
    final s = dt.second.toString().padLeft(2, '0');
    return '$h:$m:$s';
  }
}

// ─── Shared chip widget ───────────────────────────────────────────────────────

class _Chip extends StatelessWidget {
  final String label;
  final Color color;
  const _Chip({required this.label, required this.color});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withOpacity(0.18),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Text(label,
          style: TextStyle(
              fontSize: 11, fontWeight: FontWeight.w600, color: color)),
    );
  }
}
