import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'ws_service.dart';

class SettingsPage extends StatefulWidget {
  const SettingsPage({super.key});

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late final TextEditingController _ipController;
  late final TextEditingController _nameController;

  @override
  void initState() {
    super.initState();
    final ws = context.read<WsService>();
    _ipController = TextEditingController(text: ws.serverIp);
    _nameController = TextEditingController(text: ws.userName);
  }

  @override
  void dispose() {
    _ipController.dispose();
    _nameController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ws = context.watch<WsService>();
    final cs = Theme.of(context).colorScheme;

    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          // ── Server section ────────────────────────────────────────────────
          _SectionLabel('Server'),
          const SizedBox(height: 10),
          TextField(
            controller: _ipController,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: InputDecoration(
              labelText: 'NanoClaw IP Address',
              hintText: '192.168.1.x',
              prefixText: 'ws://',
              suffixText: ':3002',
              border: const OutlineInputBorder(),
              helperText: 'Find this with `ipconfig` on your desktop',
            ),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            icon: const Icon(Icons.wifi_rounded, size: 18),
            label: const Text('Save & Connect'),
            onPressed: () async {
              final ip = _ipController.text.trim();
              if (ip.isEmpty) return;
              await ws.setServerIp(ip);
              if (context.mounted) Navigator.pop(context);
            },
          ),

          const SizedBox(height: 28),

          // ── Identity section ─────────────────────────────────────────────
          _SectionLabel('Your Identity'),
          const SizedBox(height: 10),
          TextField(
            controller: _nameController,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(
              labelText: 'Your name',
              hintText: 'Tate',
              border: OutlineInputBorder(),
              helperText: 'Shown to Andy as the message sender',
            ),
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.person_outline_rounded, size: 18),
            label: const Text('Save Name'),
            onPressed: () async {
              await ws.setUserName(_nameController.text.trim());
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('Name saved'),
                    duration: Duration(seconds: 2),
                  ),
                );
              }
            },
          ),

          const SizedBox(height: 28),

          // ── Status section ────────────────────────────────────────────────
          _SectionLabel('Connection'),
          const SizedBox(height: 10),
          _StatusTile(status: ws.connectionStatus, ip: ws.serverIp),

          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.refresh_rounded, size: 18),
            label: const Text('Reconnect'),
            onPressed: () {
              ws.disconnect(scheduleReconnect: true);
            },
          ),
        ],
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  final String text;
  const _SectionLabel(this.text);

  @override
  Widget build(BuildContext context) {
    return Text(
      text.toUpperCase(),
      style: TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w700,
        letterSpacing: 1.2,
        color: Theme.of(context).colorScheme.primary,
      ),
    );
  }
}

class _StatusTile extends StatelessWidget {
  final ConnectionStatus status;
  final String ip;
  const _StatusTile({required this.status, required this.ip});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;

    final (label, color) = switch (status) {
      ConnectionStatus.connected => ('Connected to $ip', const Color(0xFF4CAF50)),
      ConnectionStatus.connecting => ('Connecting to $ip…', const Color(0xFFFFC107)),
      ConnectionStatus.disconnected => ('Disconnected', const Color(0xFFF44336)),
    };

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: cs.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          Container(
            width: 10,
            height: 10,
            decoration: BoxDecoration(
              color: color,
              shape: BoxShape.circle,
              boxShadow: [BoxShadow(color: color.withOpacity(0.45), blurRadius: 5)],
            ),
          ),
          const SizedBox(width: 12),
          Text(label, style: const TextStyle(fontSize: 15)),
        ],
      ),
    );
  }
}
