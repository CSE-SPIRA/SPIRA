import 'dart:typed_data';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../design_tokens.g.dart';
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'calendar.dart';
import 'card_event.dart';
import 'f2_style.dart';
import 'live_preparation.dart';
import 'labels.dart';
import 'order_extraction.dart';
import 'memory_sheet.dart';
import 'status_badge.dart';

String? _displayedOrder(AppController app) {
  final current = app.currentOrderId;
  final order = app.episodes[current];
  return app.mainMemory?.episodeId ??
      (order?.status == wire.EpisodeStatus.CLOSED && order!.cardIds.isNotEmpty
          ? null
          : current);
}

LinearGradient preparationBackground(AppController app) {
  final orderId = _displayedOrder(app);
  final order = app.episodes[orderId];
  final (colors, stops) = switch (orderId) {
    _ when app.mainMemory != null => (
      const [Color(0xFFF3EBDF), Color(0xFFF8F2E9), F2Tokens.paper],
      const [0.0, .28, .90],
    ),
    null when app.activeCards.isEmpty => (
      const [
        Color(0xFFEE945D),
        Color(0xFFF6B38A),
        Color(0xFFFBE0CC),
        Color(0xFFF8F4EE),
      ],
      const [0.0, .26, .47, .65],
    ),
    final id?
        when app.activeCards.isEmpty &&
            showingOrderIntake(
              order,
              app.isSharedOrder(id) ||
                  order?.status == wire.EpisodeStatus.RECEIVED ||
                  order?.status == wire.EpisodeStatus.READING,
            ) =>
      (
        const [
          Color(0xFFF5C5A5),
          Color(0xFFF9D4BB),
          Color(0xFFFBE9DA),
          F2Tokens.paper,
        ],
        const [0.0, .08, .21, .33],
      ),
    _ => (
      const [Color(0xFFF9DDC9), Color(0xFFFBE9D9), F2Tokens.paper],
      const [0.0, .08, .24],
    ),
  };
  return LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: colors,
    stops: stops,
  );
}

class Preparations extends StatelessWidget {
  const Preparations(this.app, {super.key, required this.devTools});

  final AppController app;
  final bool devTools;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) => _content(constraints.maxHeight),
  );

  Widget _content(double height) {
    final cards = app.activeCards;
    final memory = app.mainMemory;
    final orderId = _displayedOrder(app);
    final uploadHeight = (height * .63).clamp(292.0, 438.0);
    final recent = app.recentHistory.isNotEmpty;
    final notices = [
      if (app.refreshError case final error? when devTools || !app.needsToken)
        F2Notice(error, weight: F2NoticeWeight.lead, error: true),
      if (app.uploadError case final error?)
        F2Notice(error, weight: F2NoticeWeight.body, error: true),
      if (app.shareIssue case final issue?)
        F2Notice(
          switch (issue) {
            'count' => '주문 화면을 한 번에 1~3장 공유해 주세요.',
            'size' => '이미지 한 장은 5MB 이하여야 해요.',
            'format' => 'JPG 또는 PNG 주문 화면을 공유해 주세요.',
            'rejected' => '서버가 이미지를 읽을 수 없어요. 새 캡처를 공유해 주세요.',
            _ => '공유한 이미지를 열 수 없어요. 주문 화면을 다시 공유해 주세요.',
          },
          weight: F2NoticeWeight.body,
          error: true,
        ),
      if (app.uploadDeferred)
        const F2Notice('연결되면 공유한 주문을 보낼게요.', weight: F2NoticeWeight.body)
      else if (app.queuedShares > 0 && app.uploadError == null)
        const F2Notice('공유한 주문을 보내는 중이에요…', weight: F2NoticeWeight.body),
    ];
    final main = RefreshIndicator(
      onRefresh: app.sync,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 10),
        children: [
          for (final notice in notices) ...[notice, const SizedBox(height: 14)],
          if ((app.refreshError != null || app.uploadError != null) &&
              !app.needsToken)
            Padding(
              padding: const EdgeInsets.only(bottom: 14),
              child: Align(
                alignment: Alignment.centerLeft,
                child: OutlinedButton(
                  style: f2ButtonStyle(
                    shape: const RoundedRectangleBorder(borderRadius: f2Tile),
                    side: const BorderSide(color: F2Tokens.lineStrong),
                  ),
                  onPressed: app.sync,
                  child: const KoreanText('다시 시도'),
                ),
              ),
            ),
          _OrderPanel(
            key: ValueKey(orderId),
            app: app,
            orderId: orderId,
            showIntro: !recent,
            viewportHeight: height,
            uploadHeight: uploadHeight,
            memory:
                orderId != null &&
                (memory?.episodeId == orderId ||
                    cards.any(
                      (card) => card.episodeId == orderId && app.isMemory(card),
                    )),
            collapsible:
                orderId != null &&
                (memory?.episodeId == orderId ||
                    cards.any((card) => card.episodeId == orderId)),
          ),
          const SizedBox(height: 14),
          Column(
            key: const ValueKey('main-preparations'),
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: F2Tokens.space12,
            children: [
              if (memory != null)
                MemorySheet(
                  app: app,
                  key: ValueKey('memory-${app.mainMemoryCardIds.first}'),
                  rationale: app.rationaleFor(memory.episodeId),
                  episode: memory,
                  startsAt: app.memoryStart(
                    memory.episodeId,
                    app.mainMemoryCardIds,
                  ),
                  cardIds: app.mainMemoryCardIds,
                  mainCards: app.mainMemoryCards,
                  onAcknowledge: app.acknowledgeMemory,
                ),
              if (orderId == null && memory == null && recent)
                _RecentMemories(
                  app: app,
                  minHeight: (height - uploadHeight - 74).clamp(150.0, 270.0),
                ),
              for (final card in cards)
                if (app.isMemory(card))
                  MemorySheet(
                    app: app,
                    key: ValueKey('memory-${card.cardId}'),
                    rationale: app.rationaleFor(card.episodeId),
                    episode: app.episodes[card.episodeId],
                    startsAt: card.startsAt,
                    cardIds: [card.cardId],
                    mainCards: [card],
                  )
                else
                  LivePreparation(app: app, card: card),
            ],
          ),
        ],
      ),
    );
    if (!devTools || !app.demoPreview) return main;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(child: main),
        _PreviewStrip(app: app),
      ],
    );
  }
}

class _OrderPanel extends StatefulWidget {
  const _OrderPanel({
    super.key,
    required this.app,
    required this.orderId,
    required this.collapsible,
    required this.showIntro,
    required this.viewportHeight,
    required this.uploadHeight,
    this.memory = false,
  });

  final AppController app;
  final String? orderId;
  final bool collapsible;
  final bool showIntro;
  final double viewportHeight;
  final double uploadHeight;

  /// The memory sheet below shows this order itself; only the entry for the next order stays here.
  final bool memory;

  @override
  State<_OrderPanel> createState() => _OrderPanelState();
}

class _OrderPanelState extends State<_OrderPanel> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final app = widget.app;
    final orderId = widget.orderId;
    final order = app.episodes[orderId];
    final images = orderId == null
        ? const <Uint8List>[]
        : app.orderImages(orderId);
    final rationale = orderId == null ? null : app.rationaleFor(orderId);
    final cues = {
      for (final intent in rationale?.intents ?? const <wire.IntentElement>[])
        if (intent.cardId != null &&
            (order?.cardIds.contains(intent.cardId) ?? false))
          ...intent.basis.intent,
    };
    void viewPhoto(int index) => openOrderScreenshots(context, images, index);

    final received =
        orderId != null &&
        (app.isSharedOrder(orderId) ||
            order?.status == wire.EpisodeStatus.RECEIVED);
    final processing =
        orderId != null &&
        !widget.collapsible &&
        (received || order?.status == wire.EpisodeStatus.READING);
    final analyzing =
        showingOrderIntake(order, processing) &&
        !(received &&
            (order == null || order.status == wire.EpisodeStatus.RECEIVED));
    final sending =
        app.queuedShares > 0 && !app.uploadDeferred && app.uploadError == null;
    final select = app.pickingImages || app.hasPendingSelection || sending
        ? null
        : app.chooseOrderImages;
    final compactEntry = Align(
      alignment: Alignment.centerLeft,
      child: TextButton(
        style: f2ButtonStyle(),
        onPressed: select,
        child: const KoreanText('주문 분석하기'),
      ),
    );
    if (widget.memory) {
      return Column(
        key: const ValueKey('main-order'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          if (app.pickImages != null) compactEntry,
          if (app.galleryError case final error?)
            F2Notice(error, weight: F2NoticeWeight.body, error: true),
        ],
      );
    }
    return Column(
      key: const ValueKey('main-order'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        if (widget.collapsible)
          _OrderSummary(
            order: order,
            cues: cues,
            thumbnail: _expanded ? null : images.firstOrNull,
            expanded: _expanded,
            onTap: () => setState(() => _expanded = !_expanded),
            onOpenPhoto: () => viewPhoto(0),
          ),
        if (!widget.collapsible || _expanded) ...[
          if (app.pickImages != null && !widget.collapsible && !analyzing)
            if (orderId == null)
              _UploadBox(app: app, select: select, height: widget.uploadHeight)
            else
              compactEntry,
          if (app.galleryError case final error?)
            F2Notice(error, weight: F2NoticeWeight.body, error: true),
          if (app.hasPendingSelection && !app.pickingImages)
            Wrap(
              spacing: 8,
              children: [
                TextButton(
                  style: f2ButtonStyle(),
                  onPressed: app.retryGallery,
                  child: const KoreanText('다시 보내기'),
                ),
                TextButton(
                  style: f2ButtonStyle(),
                  onPressed: app.discardGallery,
                  child: const KoreanText('선택 취소'),
                ),
              ],
            ),
          if (orderId != null)
            OrderExtraction(
              key: ValueKey(orderId),
              episode: order,
              images: images,
              rationale: rationale,
              expanded: _expanded,
              cues: cues,
              onOpenPhoto: viewPhoto,
              processing: processing,
              received: received,
              photoHeight:
                  (widget.viewportHeight - (images.length > 1 ? 199 : 125))
                      .clamp(200.0, 680.0),
            )
          else if (app.pickImages == null)
            for (final instruction
                in app.platform != null
                    ? const [
                        '쇼핑 앱에서 주문 화면을 공유하면, 그 주문에 맞춰 집을 준비해요.',
                        '주문 화면을 캡처하고 공유 메뉴에서 SPIRA를 선택해 주세요.',
                      ]
                    : const ['주문 화면을 보내면 필요한 준비를 찾아드려요.'])
              KoreanText(instruction, style: f2Text(F2Tokens.typeBody)),
          // Nothing to prepare: once read, the user goes back to the upload box for the next order.
          if (orderId != null &&
              !widget.collapsible &&
              order != null &&
              order.cardIds.isEmpty &&
              (order.status == wire.EpisodeStatus.JUDGED ||
                  order.status == wire.EpisodeStatus.CLOSED))
            FilledButton(
              key: const ValueKey('order-done'),
              style: f2ActionStyle(),
              onPressed: () => app.finishOrder(orderId),
              child: const KoreanText('확인했어요'),
            ),
          if (orderId == null && widget.showIntro && app.pickImages != null)
            const _OrderIntro(),
          if (widget.collapsible && app.pickImages != null) compactEntry,
        ],
      ],
    );
  }
}

class _UploadBox extends StatelessWidget {
  const _UploadBox({
    required this.app,
    required this.select,
    required this.height,
  });

  final AppController app;
  final VoidCallback? select;
  final double height;

  @override
  Widget build(BuildContext context) => Material(
    key: const ValueKey('upload-box'),
    color: reviewPaper,
    borderRadius: f2Panel,
    clipBehavior: Clip.antiAlias,
    child: ConstrainedBox(
      constraints: BoxConstraints(minHeight: height),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Align(
              alignment: Alignment.centerRight,
              child: ExcludeSemantics(
                child: CustomPaint(
                  size: Size(
                    height >= 390 ? 184 : 131,
                    height >= 390 ? 190 : 128,
                  ),
                  painter: const _UploadArtwork(),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 6,
                children: [
                  KoreanText(
                    '온라인 주문 화면\n캡처를 올려 주세요',
                    style: f2Text(25, weight: FontWeight.w800, height: 1.33),
                  ),
                  KoreanText('(1~3장)', style: f2Text(F2Tokens.typeSupport)),
                ],
              ),
            ),
            TextButton(
              onPressed: select,
              style: f2ButtonStyle(
                background: reviewOrange,
                foreground: reviewPaper,
                shape: const RoundedRectangleBorder(borderRadius: f2Tile),
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 15,
                ),
                fontSize: 17,
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                spacing: 8,
                children: [
                  ExcludeSemantics(
                    child: app.pickingImages
                        ? const SizedBox.square(
                            dimension: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.add, size: 20),
                  ),
                  const Flexible(child: KoreanText('주문 분석하기')),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class _UploadArtwork extends CustomPainter {
  const _UploadArtwork();

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    canvas.scale(size.shortestSide / 184);
    canvas.drawCircle(
      Offset.zero,
      82,
      Paint()..color = const Color(0xFFFFE6D0),
    );
    void receipt(double tilt, Color paper, bool front) {
      canvas.save();
      canvas.rotate(tilt);
      final page = RRect.fromLTRBR(-40, -57, 40, 55, const Radius.circular(8));
      canvas.drawRRect(page, Paint()..color = paper);
      canvas.drawRRect(
        page,
        Paint()
          ..color = const Color(0xFFE6A789)
          ..style = PaintingStyle.stroke,
      );
      if (front) {
        for (var i = 0; i < 5; i++) {
          final y = -35.0 + i * 16;
          final width = i == 0
              ? 24.0
              : i == 4
              ? 35.0
              : 54.0;
          canvas.drawLine(
            Offset(-26, y),
            Offset(-26 + width, y),
            Paint()
              ..color = i == 0 ? reviewInk : const Color(0xFFDDA991)
              ..strokeWidth = i == 0 ? 6 : 4
              ..strokeCap = StrokeCap.round,
          );
        }
      }
      canvas.restore();
    }

    receipt(.20, const Color(0xFFF6B18B), false);
    receipt(-.17, const Color(0xFFFFF8EE), true);
    final corner = Paint()
      ..color = reviewInk
      ..strokeWidth = 1.4
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;
    for (final x in [-1.0, 1.0]) {
      for (final y in [-1.0, 1.0]) {
        canvas.drawPath(
          Path()
            ..moveTo(84 * x, 62 * y)
            ..lineTo(84 * x, 71 * y)
            ..quadraticBezierTo(84 * x, 80 * y, 74 * x, 80 * y)
            ..lineTo(66 * x, 80 * y),
          corner,
        );
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_UploadArtwork oldDelegate) => false;
}

class _OrderIntro extends StatelessWidget {
  const _OrderIntro();

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(top: 2),
    padding: const EdgeInsets.only(top: 14),
    decoration: const BoxDecoration(
      border: Border(top: BorderSide(color: F2Tokens.line)),
    ),
    child: Column(
      spacing: 10,
      children: [
        for (final (index, step) in const [
          '온라인 주문 화면 캡처를 올려요',
          'SPIRA가 그날에 맞는 준비를 정해요',
          '그날 집이 알아서 맞춰 움직여요',
        ].indexed)
          Row(
            spacing: 10,
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              KoreanText(
                '${index + 1}.',
                style: f2Text(
                  F2Tokens.typeSupport,
                  color: F2Tokens.muted,
                  weight: FontWeight.w800,
                  numbers: true,
                ),
              ),
              Expanded(
                child: KoreanText(
                  step,
                  style: f2Text(F2Tokens.typeSupport, color: F2Tokens.inkSoft),
                ),
              ),
            ],
          ),
      ],
    ),
  );
}

class _RecentMemories extends StatelessWidget {
  const _RecentMemories({required this.app, required this.minHeight});

  final AppController app;
  final double minHeight;

  @override
  Widget build(BuildContext context) {
    final rows = app.recentHome;
    if (rows.isEmpty) return const SizedBox.shrink();

    String day(String raw) {
      final date = seoulDay(raw);
      return '${date.month}월 ${date.day}일';
    }

    String items(String episodeId, int? count) {
      final order = app.pastEpisode(episodeId);
      final types = <String>{
        for (final item in order?.items ?? const <wire.EpisodeItem>[])
          if (item.type.isNotEmpty) item.type,
      }.toList();
      if (types.isEmpty) {
        final n = order?.itemCount ?? count;
        return n == null ? '주문' : '품목 $n개';
      }
      final shown = types.take(3).join(', ');
      return types.length > 3 ? '$shown 외 ${types.length - 3}개' : shown;
    }

    final tiles = [
      for (final row in rows)
        ClipPath(
          clipper: const ReceiptEdge(),
          child: Material(
            key: ValueKey(
              '${row.cardId == null ? 'recent-order' : 'recent-memory'}-${row.episodeId}',
            ),
            color: reviewPaper,
            child: InkWell(
              onTap: row.cardId == null
                  ? null
                  : () {
                      final memory = app.memoryDates
                          .where((entry) => entry.episodeId == row.episodeId)
                          .firstOrNull;
                      if (memory == null) return;
                      showModalBottomSheet<void>(
                        context: context,
                        backgroundColor: F2Tokens.paper,
                        isScrollControlled: true,
                        useSafeArea: true,
                        showDragHandle: true,
                        builder: (context) => MemoryDetailSheet(app, memory),
                      );
                    },
              child: Ink(
                decoration: BoxDecoration(
                  gradient: const LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [reviewPaper, Color(0xFFF7EFE3)],
                  ),
                  border: Border.all(color: reviewLine),
                  borderRadius: const BorderRadius.vertical(
                    top: Radius.circular(8),
                  ),
                ),
                child: ConstrainedBox(
                  constraints: BoxConstraints(minHeight: minHeight),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(9, 10, 9, 15),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        KoreanText(
                          day(row.at),
                          style: f2Text(
                            11,
                            color: F2Tokens.muted,
                            numbers: true,
                          ),
                        ),
                        const SizedBox(height: 8),
                        const ReceiptRule(),
                        const SizedBox(height: 8),
                        KoreanText(switch (row.cardId) {
                          final cardId? =>
                            cardEvent(app, row.episodeId, cardId)?.title ??
                                '준비',
                          null => '주문',
                        }, style: f2Text(15, weight: FontWeight.w800)),
                        const SizedBox(height: 4),
                        KoreanText(
                          items(
                            row.episodeId,
                            app.recentHistory
                                .where(
                                  (entry) => entry.episodeId == row.episodeId,
                                )
                                .firstOrNull
                                ?.itemCount,
                          ),
                          style: f2Text(11, color: F2Tokens.inkSoft),
                        ),
                        const Spacer(),
                        const SizedBox(height: 10),
                        const ReceiptRule(),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
    ];
    return Column(
      key: const ValueKey('recent-memories'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 9,
      children: [
        KoreanText('최근 기록', style: f2Text(16, weight: FontWeight.w800)),
        LayoutBuilder(
          builder: (context, constraints) {
            if (constraints.maxWidth < 312 ||
                MediaQuery.textScalerOf(context).scale(12) > 16) {
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 8,
                children: [
                  for (final tile in tiles) IntrinsicHeight(child: tile),
                ],
              );
            }
            return IntrinsicHeight(
              child: Row(
                spacing: 8,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [for (final tile in tiles) Expanded(child: tile)],
              ),
            );
          },
        ),
      ],
    );
  }
}

class _OrderSummary extends StatelessWidget {
  const _OrderSummary({
    required this.order,
    required this.cues,
    required this.thumbnail,
    required this.expanded,
    required this.onTap,
    required this.onOpenPhoto,
  });

  final wire.Episode? order;
  final Set<String> cues;
  final Uint8List? thumbnail;
  final bool expanded;
  final VoidCallback onTap;
  final VoidCallback onOpenPhoto;

  @override
  Widget build(BuildContext context) {
    final episode = order;
    if (episode == null && thumbnail == null) return const SizedBox.shrink();
    final items = episode?.items ?? const <wire.EpisodeItem>[];
    final names = cues
        .where((type) => items.any((item) => item.type == type))
        .take(3)
        .toList();
    if (names.isEmpty && items.isNotEmpty) names.add(items.first.name);
    final count = episode?.itemCount;
    final countLabel = count == null ? '주문' : '주문 $count개';
    final maskedCount = episode?.maskedCount ?? 0;
    final details = names.isNotEmpty
        ? ' ${names.join(', ')}${count != null && count > names.length ? ' 외 ${count - names.length}개' : ''}'
        : maskedCount > 0
        ? ' 가린 품목 $maskedCount개'
        : null;
    return Material(
      key: const ValueKey('order-scan-line'),
      type: MaterialType.transparency,
      child: Row(
        children: [
          if (thumbnail case final photo?)
            Tooltip(
              message: '주문 사진 크게 보기',
              child: Semantics(
                button: true,
                child: InkWell(
                  focusColor: F2Tokens.nowHalo,
                  borderRadius: f2Tile,
                  onTap: onOpenPhoto,
                  child: SizedBox.square(
                    dimension: f2TapSize,
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: OrderPicture(
                        photo,
                        width: 32,
                        height: 40,
                        thumbnail: true,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          Expanded(
            child: Semantics(
              expanded: expanded,
              button: true,
              child: InkWell(
                onTap: onTap,
                borderRadius: f2Tile,
                focusColor: F2Tokens.nowHalo,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: f2TapSize),
                  child: Row(
                    spacing: F2Tokens.space8,
                    children: [
                      Expanded(
                        child: KoreanText.rich(
                          TextSpan(
                            children: [
                              TextSpan(
                                text: countLabel,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              if (details != null) TextSpan(text: details),
                            ],
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: f2Text(
                            F2Tokens.typeSupport,
                            color: expanded ? F2Tokens.ink : F2Tokens.inkSoft,
                          ),
                        ),
                      ),
                      CustomPaint(
                        size: const Size.square(F2Tokens.typeBody),
                        painter: _SummaryChevron(expanded),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SummaryChevron extends CustomPainter {
  const _SummaryChevron(this.expanded);

  final bool expanded;

  @override
  void paint(Canvas canvas, Size size) {
    final edge = expanded ? 10.0 : 6.0;
    final middle = expanded ? 6.0 : 10.0;
    canvas.drawPath(
      Path()
        ..moveTo(4, edge)
        ..lineTo(7.5, middle)
        ..lineTo(11, edge),
      Paint()
        ..color = F2Tokens.muted
        ..strokeWidth = 1.4
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round
        ..style = PaintingStyle.stroke,
    );
  }

  @override
  bool shouldRepaint(_SummaryChevron oldDelegate) =>
      expanded != oldDelegate.expanded;
}

Future<void> openOrderScreenshots(
  BuildContext context,
  List<Uint8List> images,
  int index,
) => showDialog<void>(
  context: context,
  useSafeArea: false,
  builder: (context) => _OrderScreenshots(images, index),
);

class _OrderScreenshots extends StatefulWidget {
  const _OrderScreenshots(this.images, this.initialIndex);

  final List<Uint8List> images;
  final int initialIndex;

  @override
  State<_OrderScreenshots> createState() => _OrderScreenshotsState();
}

class _OrderScreenshotsState extends State<_OrderScreenshots> {
  late int _index = widget.initialIndex;

  @override
  Widget build(BuildContext context) {
    final count = widget.images.length;
    final control = f2ButtonStyle(
      background: F2Tokens.nightControl,
      foreground: F2Tokens.paper,
      disabledBackground: F2Tokens.night,
      disabledForeground: F2Tokens.controlIdle,
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
    );
    return Dialog.fullscreen(
      backgroundColor: F2Tokens.night,
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: 12,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(4, 8, 4, 4),
                child: Row(
                  spacing: 4,
                  children: [
                    Expanded(
                      child: KoreanText(
                        '주문 사진',
                        style: f2Text(
                          F2Tokens.typeSupport,
                          color: F2Tokens.paper,
                          weight: FontWeight.w700,
                          tracking: -.02,
                        ),
                      ),
                    ),
                    Tooltip(
                      message: '닫기',
                      excludeFromSemantics: true,
                      child: TextButton(
                        style: control,
                        onPressed: () => Navigator.of(context).pop(),
                        child: const KoreanText('닫기'),
                      ),
                    ),
                    if (count > 1) ...[
                      Tooltip(
                        message: '이전 사진',
                        child: TextButton(
                          style: control,
                          onPressed: _index == 0
                              ? null
                              : () => setState(() => _index--),
                          child: const Text('‹'),
                        ),
                      ),
                      Tooltip(
                        message: '다음 사진',
                        child: TextButton(
                          style: control,
                          onPressed: _index == count - 1
                              ? null
                              : () => setState(() => _index++),
                          child: const Text('›'),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Flexible(
                child: SizedBox(
                  height: 620,
                  child: ClipRRect(
                    borderRadius: f2Tile,
                    child: InteractiveViewer(
                      key: ValueKey(_index),
                      child: OrderPicture(
                        widget.images[_index],
                        label: '주문 사진 ${_index + 1}',
                        dark: true,
                      ),
                    ),
                  ),
                ),
              ),
              if (count > 1)
                KoreanText(
                  '${_index + 1}/$count',
                  textAlign: TextAlign.center,
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: F2Tokens.lineStrong,
                    weight: FontWeight.w700,
                    numbers: true,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PreviewStrip extends StatelessWidget {
  const _PreviewStrip({required this.app});

  final AppController app;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: DesignTokens.space20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Divider(height: 1),
          if (app.exampleShareError case final error?) StatusMessage(error),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              KoreanText(
                fixturePreviewLabel,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              TextButton(
                onPressed: app.canShareExample ? app.shareExample : null,
                child: KoreanText(
                  app.sharingExample ? '주문을 보내는 중…' : '예시 주문으로 공유',
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
