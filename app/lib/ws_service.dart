import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

enum ConnectionStatus { disconnected, connecting, connected }

class ChatMessage {
  final String text;
  final bool isFromMe;
  final DateTime timestamp;

  const ChatMessage({
    required this.text,
    required this.isFromMe,
    required this.timestamp,
  });
}

class SwarmSpecialist {
  final String model;
  final bool isActive;
  final String preview;

  const SwarmSpecialist({
    required this.model,
    required this.isActive,
    this.preview = '',
  });

  SwarmSpecialist copyWith({String? model, bool? isActive, String? preview}) {
    return SwarmSpecialist(
      model: model ?? this.model,
      isActive: isActive ?? this.isActive,
      preview: preview ?? this.preview,
    );
  }
}

class SwarmTimelineEvent {
  final String event;
  final String model;
  final String? preview;
  final DateTime timestamp;

  const SwarmTimelineEvent({
    required this.event,
    required this.model,
    this.preview,
    required this.timestamp,
  });
}

class WsService extends ChangeNotifier {
  final SharedPreferences _prefs;

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _subscription;
  Timer? _reconnectTimer;

  final List<ChatMessage> messages = [];
  ConnectionStatus connectionStatus = ConnectionStatus.disconnected;
  bool isThinking = false;

  // Swarm state
  SwarmSpecialist? specialist1;
  SwarmSpecialist? specialist2;
  int _nextSpecialistSlot = 1;
  final List<SwarmTimelineEvent> swarmTimeline = [];
  List<String> availableModels = [];

  int _reconnectDelay = 1;

  String get serverIp => _prefs.getString('server_ip') ?? '192.168.1.x';
  String get userName => _prefs.getString('user_name') ?? 'Tate';
  String get deviceName => _prefs.getString('device_name') ?? 'NanoClaw Mobile';
  String get _assignedJid => _prefs.getString('assigned_jid') ?? '';

  WsService(this._prefs) {
    _connect();
  }

  Future<void> setServerIp(String ip) async {
    await _prefs.setString('server_ip', ip);
    _reconnectDelay = 1;
    disconnect(scheduleReconnect: true);
  }

  Future<void> setUserName(String name) async {
    await _prefs.setString('user_name', name);
  }

  Future<void> _connect() async {
    final ip = serverIp;
    if (ip == '192.168.1.x' || ip.isEmpty) return;

    connectionStatus = ConnectionStatus.connecting;
    notifyListeners();

    try {
      _channel = WebSocketChannel.connect(Uri.parse('ws://$ip:3002'));

      _subscription = _channel!.stream.listen(
        _onData,
        onError: _onError,
        onDone: _onDone,
        cancelOnError: false,
      );

      await _channel!.ready;

      _sendRaw({
        'type': 'connect',
        'deviceName': deviceName,
        if (_assignedJid.isNotEmpty) 'jid': _assignedJid,
      });
    } catch (_) {
      connectionStatus = ConnectionStatus.disconnected;
      notifyListeners();
      _scheduleReconnect();
    }
  }

  void _onData(dynamic data) {
    Map<String, dynamic> msg;
    try {
      msg = jsonDecode(data as String) as Map<String, dynamic>;
    } catch (_) {
      return;
    }

    final type = msg['type'] as String?;

    switch (type) {
      case 'connected':
        connectionStatus = ConnectionStatus.connected;
        _reconnectDelay = 1;
        final jid = msg['jid'] as String?;
        if (jid != null && jid.isNotEmpty) {
          _prefs.setString('assigned_jid', jid);
        }
        notifyListeners();

      case 'message':
        final text = msg['text'] as String?;
        if (text != null && text.isNotEmpty) {
          messages.add(ChatMessage(
            text: text,
            isFromMe: false,
            timestamp: DateTime.now(),
          ));
          isThinking = false;
          notifyListeners();
        }

      case 'status':
        final status = msg['status'] as String?;
        final thinking = status == 'thinking';
        if (thinking != isThinking) {
          isThinking = thinking;
          notifyListeners();
        }

      case 'swarm_event':
        _handleSwarmEvent(msg);

      case 'models':
        final data = msg['data'] as List<dynamic>?;
        if (data != null) {
          availableModels = data.map((e) => e.toString()).toList();
          notifyListeners();
        }
    }
  }

  void _handleSwarmEvent(Map<String, dynamic> msg) {
    final event = msg['event'] as String? ?? '';
    final model = msg['model'] as String? ?? '';
    final preview = msg['preview'] as String?;

    swarmTimeline.add(SwarmTimelineEvent(
      event: event,
      model: model,
      preview: preview,
      timestamp: DateTime.now(),
    ));

    if (event == 'specialist_start') {
      if (_nextSpecialistSlot == 1) {
        specialist1 = SwarmSpecialist(model: model, isActive: true);
        _nextSpecialistSlot = 2;
      } else {
        specialist2 = SwarmSpecialist(model: model, isActive: true);
        _nextSpecialistSlot = 1;
      }
    } else if (event == 'specialist_done') {
      if (specialist1?.model == model && specialist1?.isActive == true) {
        specialist1 =
            specialist1!.copyWith(isActive: false, preview: preview ?? '');
      } else if (specialist2?.model == model &&
          specialist2?.isActive == true) {
        specialist2 =
            specialist2!.copyWith(isActive: false, preview: preview ?? '');
      }
    }

    notifyListeners();
  }

  void _onError(Object error) {
    _handleDisconnect();
  }

  void _onDone() {
    _handleDisconnect();
  }

  void _handleDisconnect() {
    if (connectionStatus == ConnectionStatus.disconnected) return;
    connectionStatus = ConnectionStatus.disconnected;
    isThinking = false;
    _subscription?.cancel();
    _subscription = null;
    _channel = null;
    notifyListeners();
    _scheduleReconnect();
  }

  void _scheduleReconnect() {
    _reconnectTimer?.cancel();
    final delay = _reconnectDelay;
    _reconnectDelay = (_reconnectDelay * 2).clamp(1, 30);
    _reconnectTimer = Timer(Duration(seconds: delay), _connect);
  }

  void _sendRaw(Map<String, dynamic> payload) {
    try {
      _channel?.sink.add(jsonEncode(payload));
    } catch (_) {}
  }

  void sendMessage(String text) {
    if (connectionStatus != ConnectionStatus.connected || text.trim().isEmpty) {
      return;
    }
    messages.add(ChatMessage(
      text: text.trim(),
      isFromMe: true,
      timestamp: DateTime.now(),
    ));
    // Reset specialist panels for the new task
    specialist1 = null;
    specialist2 = null;
    _nextSpecialistSlot = 1;
    notifyListeners();

    _sendRaw({
      'type': 'message',
      'text': text.trim(),
      'sender': userName,
    });
  }

  void requestModels() {
    _sendRaw({'type': 'get_models'});
  }

  void disconnect({bool scheduleReconnect = false}) {
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _subscription?.cancel();
    _subscription = null;
    _channel?.sink.close();
    _channel = null;
    connectionStatus = ConnectionStatus.disconnected;
    isThinking = false;
    notifyListeners();
    if (scheduleReconnect) _scheduleReconnect();
  }

  @override
  void dispose() {
    disconnect();
    super.dispose();
  }
}
