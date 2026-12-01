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

class Preparations extends StatelessWidget {
  const Preparations(this.app, {super.key, required this.devTools});

  final AppController app;
  final bool devTools;

  @override
  Widget build(BuildContext context) {
    final cards = app.activeCards;
    final memory = app.mainMemory;
    final current = app.currentOrderId;
    final previous = app.episodes[current];
    final orderId =
        memory?.episodeId ??
        (previous?.status == wire.EpisodeStatus.CLOSED &&
                previous!.cardIds.isNotEmpty
            ? null
            : current);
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
        padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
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
                _RecentMemories(app: app),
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
    this.memory = false,
  });

  final AppController app;
  final String? orderId;
  final bool collapsible;
  final bool showIntro;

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
          if (app.pickImages != null && !widget.collapsible)
            if (orderId == null)
              _UploadBox(app: app, select: select)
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
              processing:
                  !widget.collapsible &&
                  (app.isSharedOrder(orderId) ||
                      order?.status == wire.EpisodeStatus.RECEIVED ||
                      order?.status == wire.EpisodeStatus.READING),
              received:
                  app.isSharedOrder(orderId) ||
                  order?.status == wire.EpisodeStatus.RECEIVED,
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
          if (orderId == null && widget.showIntro && app.pickImages != null)
            const _OrderIntro(),
          if (widget.collapsible && app.pickImages != null) compactEntry,
        ],
      ],
    );
  }
}

class _UploadBox extends StatelessWidget {
  const _UploadBox({required this.app, required this.select});

  final AppController app;
  final VoidCallback? select;

  @override
  Widget build(BuildContext context) {
    final ink = select == null ? F2Tokens.muted : F2Tokens.ink;
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: f2Panel,
        boxShadow: select == null ? null : const [f2RaisedShadow],
      ),
      child: Material(
        key: const ValueKey('upload-box'),
        color: select == null ? F2Tokens.surfaceDisabled : F2Tokens.raised,
        borderRadius: f2Panel,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: select,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 300),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.center,
                mainAxisAlignment: MainAxisAlignment.center,
                spacing: 10,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: CircleAvatar(
                      radius: 34,
                      backgroundColor: ink,
                      foregroundColor: F2Tokens.raised,
                      child: app.pickingImages
                          ? const SizedBox.square(
                              dimension: 24,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: F2Tokens.raised,
                              ),
                            )
                          : ExcludeSemantics(
                              child: Text(
                                '+',
                                style: f2Text(
                                  F2Tokens.typeTitle,
                                  color: F2Tokens.raised,
                                  weight: FontWeight.w700,
                                  height: 1,
                                  numbers: true,
                                ),
                              ),
                            ),
                    ),
                  ),
                  KoreanText(
                    '주문 분석하기',
                    textAlign: TextAlign.center,
                    style: f2Text(
                      F2Tokens.typeHero,
                      color: ink,
                      weight: FontWeight.w800,
                      height: 1.18,
                      tracking: -.035,
                    ),
                  ),
                  KoreanText(
                    '온라인 주문 화면 캡처를 올려 주세요 (1~3장)',
                    textAlign: TextAlign.center,
                    style: f2Text(
                      F2Tokens.typeSupport,
                      color: select == null ? F2Tokens.muted : F2Tokens.inkSoft,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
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
  const _RecentMemories({required this.app});

  final AppController app;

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

    Widget tile({
      required Key key,
      required String title,
      required String subtitle,
      bool memory = false,
      VoidCallback? onTap,
    }) => Material(
      key: key,
      borderRadius: f2Tile,
      color: F2Tokens.surface,
      child: InkWell(
        borderRadius: f2Tile,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: f2TapSize),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            child: Row(
              spacing: 10,
              children: [
                Icon(
                  memory ? Icons.bookmark : Icons.receipt_long_outlined,
                  size: 16,
                  color: memory ? F2Tokens.now : F2Tokens.muted,
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    spacing: 3,
                    children: [
                      KoreanText(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: f2Text(
                          F2Tokens.typeSupport,
                          color: memory ? F2Tokens.ink : F2Tokens.inkSoft,
                          weight: FontWeight.w800,
                        ),
                      ),
                      KoreanText(
                        subtitle,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: f2Text(
                          F2Tokens.typeSupport,
                          color: F2Tokens.muted,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );

    return Column(
      key: const ValueKey('recent-memories'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        KoreanText(
          '최근 기록',
          style: f2Text(
            F2Tokens.typeSupport,
            color: F2Tokens.muted,
            weight: FontWeight.w800,
          ),
        ),
        for (final row in rows)
          if (row.cardId case final cardId?)
            tile(
              key: ValueKey('recent-memory-${row.episodeId}'),
              memory: true,
              title: switch (cardEvent(app, row.episodeId, cardId)) {
                (when: _, title: final title?) => '${day(row.at)} · $title',
                _ => '${day(row.at)} · 준비',
              },
              subtitle: items(row.episodeId, null),
              onTap: () {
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
            )
          else
            tile(
              key: ValueKey('recent-order-${row.episodeId}'),
              title: '${day(row.at)} · 주문',
              subtitle: items(
                row.episodeId,
                app.recentHistory
                    .where((entry) => entry.episodeId == row.episodeId)
                    .firstOrNull
                    ?.itemCount,
              ),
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
