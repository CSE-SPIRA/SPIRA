import 'dart:typed_data';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../app_controller.dart';
import '../contracts.dart' as wire;
import '../design_tokens.g.dart';
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'calendar.dart';
import 'f2_style.dart';
import 'live_preparation.dart';
import 'labels.dart';
import 'order_extraction.dart';
import 'memory_sheet.dart';
import 'status_badge.dart';

class Preparations extends StatelessWidget {
  const Preparations(
    this.app, {
    super.key,
    required this.devTools,
    this.f2 = false,
  });

  final AppController app;
  final bool devTools;
  final bool f2;

  @override
  Widget build(BuildContext context) {
    final orderId = app.currentOrderId;
    final cards = app.activeCards;
    final memory = app.mainMemory;
    final main = RefreshIndicator(
      onRefresh: app.sync,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: f2
            ? const EdgeInsets.fromLTRB(
                F2Tokens.space20,
                10,
                F2Tokens.space20,
                F2Tokens.space20,
              )
            : const EdgeInsets.fromLTRB(
                DesignTokens.space20,
                DesignTokens.space12,
                DesignTokens.space20,
                DesignTokens.space32,
              ),
        children: [
          if (app.refreshError case final error?) StatusMessage(error),
          if (app.uploadError case final error?) StatusMessage(error),
          if (app.shareIssue case final issue?)
            StatusMessage(switch (issue) {
              'count' => '주문 화면을 한 번에 1~3장 공유해 주세요.',
              'size' => '이미지 한 장은 5MB 이하여야 해요.',
              'format' => 'JPG 또는 PNG 주문 화면을 공유해 주세요.',
              'rejected' => '서버가 이미지를 읽을 수 없어요. 새 캡처를 공유해 주세요.',
              _ => '공유한 이미지를 열 수 없어요. 주문 화면을 다시 공유해 주세요.',
            }),
          if (app.uploadDeferred)
            const StatusMessage('연결되면 공유한 주문을 보낼게요.')
          else if (app.queuedShares > 0 && app.uploadError == null)
            const StatusMessage('공유한 주문을 보내는 중이에요…'),
          if ((app.refreshError != null || app.uploadError != null) &&
              !app.needsToken)
            Align(
              alignment: Alignment.centerLeft,
              child: OutlinedButton(
                onPressed: app.sync,
                child: const KoreanText('다시 시도'),
              ),
            ),
          _OrderPanel(
            key: ValueKey(orderId),
            app: app,
            orderId: orderId,
            f2:
                f2 &&
                cards.any(
                  (card) => card.episodeId == orderId && !app.isMemory(card),
                ),
            collapsible:
                orderId != null &&
                (memory?.episodeId == orderId ||
                    cards.any((card) => card.episodeId == orderId)),
          ),
          SizedBox(height: f2 ? 14 : 18),
          Column(
            key: const ValueKey('main-preparations'),
            crossAxisAlignment: CrossAxisAlignment.stretch,
            spacing: F2Tokens.space12,
            children: [
              if (memory != null)
                MemorySheet(
                  key: ValueKey('memory-${app.mainMemoryCardIds.first}'),
                  rationale: app.rationaleFor(memory.episodeId),
                  episode: memory,
                  startsAt: app.memoryStart(
                    memory.episodeId,
                    app.mainMemoryCardIds,
                  ),
                  cardIds: app.mainMemoryCardIds,
                  onAcknowledge: app.acknowledgeMemory,
                ),
              if (orderId == null && memory == null) _RecentMemories(app: app),
              for (final card in cards)
                if (app.isMemory(card))
                  MemorySheet(
                    key: ValueKey('memory-${card.cardId}'),
                    rationale: app.rationaleFor(card.episodeId),
                    episode: app.episodes[card.episodeId],
                    startsAt: card.startsAt,
                    cardIds: [card.cardId],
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
    required this.f2,
  });

  final AppController app;
  final String? orderId;
  final bool collapsible;
  final bool f2;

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
    final theme = Theme.of(context);
    return Column(
      key: const ValueKey('main-order'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: DesignTokens.space8,
      children: [
        if (widget.collapsible)
          if (widget.f2)
            _F2OrderSummary(
              order: order,
              cues: [
                for (final intent
                    in orderId == null
                        ? const <wire.IntentElement>[]
                        : app.rationaleFor(orderId)?.intents ??
                              const <wire.IntentElement>[])
                  if (intent.cardId != null &&
                      (order?.cardIds.contains(intent.cardId) ?? false))
                    ...intent.basis.intent,
              ],
              images: images,
              expanded: _expanded,
              onTap: () => setState(() => _expanded = !_expanded),
            )
          else
            _OrderSummary(
              order: order,
              images: images,
              expanded: _expanded,
              onTap: () => setState(() => _expanded = !_expanded),
            ),
        if (!widget.collapsible || _expanded) ...[
          if (!widget.collapsible)
            KoreanText('주문', style: theme.textTheme.headlineMedium),
          if (app.pickImages != null && orderId == null)
            _UploadBox(app: app)
          else if (app.pickImages != null)
            Align(
              alignment: Alignment.centerLeft,
              child: _galleryButton(app, secondary: widget.collapsible),
            ),
          if (app.galleryError case final error?) StatusMessage(error),
          if (app.hasPendingSelection && !app.pickingImages)
            Wrap(
              spacing: 8,
              children: [
                OutlinedButton(
                  onPressed: app.retryGallery,
                  child: const KoreanText('다시 보내기'),
                ),
                TextButton(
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
              rationale: app.rationaleFor(orderId),
              // An order shared elsewhere (another device or the presenter)
              // shows the same staged wait while the Server reads it.
              processing:
                  !widget.collapsible &&
                  (app.isSharedOrder(orderId) ||
                      order?.status == wire.EpisodeStatus.RECEIVED ||
                      order?.status == wire.EpisodeStatus.READING),
              received:
                  app.accepted.contains(orderId) ||
                  app.orderImages(orderId).isNotEmpty,
            )
          else if (app.pickImages != null)
            const SizedBox.shrink()
          else if (app.platform != null) ...[
            const KoreanText('쇼핑 앱에서 주문 화면을 공유하면, 그 주문에 맞춰 집을 준비해요.'),
            const KoreanText('주문 화면을 캡처하고 공유 메뉴에서 SPIRA를 선택해 주세요.'),
          ] else
            const KoreanText('주문 화면을 보내면 필요한 준비를 찾아드려요.'),
        ],
      ],
    );
  }

  Widget _galleryButton(AppController app, {required bool secondary}) {
    final select = app.pickingImages || app.hasPendingSelection
        ? null
        : app.chooseOrderImages;
    const icon = Icon(Icons.photo_library_outlined);
    const label = KoreanText('주문 분석하기');
    return secondary
        ? OutlinedButton.icon(onPressed: select, icon: icon, label: label)
        : FilledButton.icon(onPressed: select, icon: icon, label: label);
  }
}

// Before an order: a large box to send the order screenshots (gallery on Android, file picker on the web).
class _UploadBox extends StatelessWidget {
  const _UploadBox({required this.app});

  final AppController app;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final select = app.pickingImages || app.hasPendingSelection
        ? null
        : app.chooseOrderImages;
    return Semantics(
      button: true,
      label: '주문 분석하기',
      child: Material(
        key: const ValueKey('upload-box'),
        color: colors.surfaceContainerLow,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(DesignTokens.radius8 * 2),
          side: BorderSide(color: colors.primary, width: 1.5),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: select,
          child: Padding(
            padding: const EdgeInsets.symmetric(
              vertical: DesignTokens.space32,
              horizontal: DesignTokens.space20,
            ),
            child: Column(
              spacing: DesignTokens.space12,
              children: [
                CircleAvatar(
                  radius: 32,
                  backgroundColor: colors.primary,
                  foregroundColor: colors.onPrimary,
                  child: app.pickingImages
                      ? const SizedBox.square(
                          dimension: 24,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.add, size: 36),
                ),
                KoreanText('주문 분석하기', style: theme.textTheme.titleLarge),
                KoreanText(
                  '온라인 주문 화면 캡처를 올려 주세요 (1~3장)',
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: colors.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

// Below the upload box: this home's recent memories as cards. Preparation memories (closed orders with cards,
// as on Calendar) first, then recent orders without cards, five at most.
class _RecentMemories extends StatelessWidget {
  const _RecentMemories({required this.app});

  final AppController app;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final muted = theme.textTheme.bodySmall?.copyWith(
      color: colors.onSurfaceVariant,
    );
    final prepared = app.memoryDates.toList()
      ..sort((a, b) => b.startsAt.compareTo(a.startsAt));
    final shown = prepared.take(5).toList();
    final memoryIds = {for (final m in prepared) m.episodeId};
    final orders = app.recentHistory
        .where((row) => !memoryIds.contains(row.episodeId))
        .take(5 - shown.length)
        .toList();
    String day(String raw) {
      final d = seoulDay(raw);
      return '${d.month}월 ${d.day}일';
    }

    Widget tile({
      required Key key,
      required IconData icon,
      required String title,
      required String subtitle,
      VoidCallback? onTap,
    }) => Card(
      key: key,
      margin: EdgeInsets.zero,
      elevation: 0,
      color: colors.surfaceContainerLow,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesignTokens.radius8 * 1.5),
        side: BorderSide(color: colors.outlineVariant),
      ),
      child: ListTile(
        leading: Icon(icon, color: colors.primary),
        title: KoreanText(title),
        subtitle: KoreanText(subtitle),
        trailing: onTap == null ? null : const Icon(Icons.chevron_right),
        onTap: onTap,
      ),
    );

    return Column(
      key: const ValueKey('recent-memories'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: DesignTokens.space8,
      children: [
        KoreanText('최근 이 집의 기억', style: theme.textTheme.titleMedium),
        if (shown.isEmpty && orders.isEmpty) ...[
          KoreanText('1. 온라인 주문 화면 캡처를 올려요', style: muted),
          KoreanText('2. SPIRA가 그날에 맞는 준비를 정해요', style: muted),
          KoreanText('3. 그날 집이 알아서 맞춰 움직여요', style: muted),
        ],
        for (final memory in shown)
          tile(
            key: ValueKey('recent-memory-${memory.episodeId}'),
            icon: Icons.event_available_outlined,
            title: '${day(memory.startsAt)} · 준비 기억',
            subtitle: '그날의 준비와 집의 반응',
            onTap: () => showModalBottomSheet<void>(
              context: context,
              isScrollControlled: true,
              useSafeArea: true,
              showDragHandle: true,
              builder: (context) => MemoryDetailSheet(app, memory),
            ),
          ),
        for (final row in orders)
          tile(
            key: ValueKey('recent-order-${row.episodeId}'),
            icon: Icons.shopping_bag_outlined,
            title: '${day(row.sharedAt)} · 주문',
            subtitle: switch (app.episodes[row.episodeId]) {
              final episode? when episode.items.isNotEmpty =>
                episode.items.map((item) => item.type).take(4).join(', '),
              _ => '품목 ${row.itemCount}개',
            },
          ),
      ],
    );
  }
}

class _OrderSummary extends StatelessWidget {
  const _OrderSummary({
    required this.order,
    required this.images,
    required this.expanded,
    required this.onTap,
  });

  final wire.Episode? order;
  final List<Uint8List> images;
  final bool expanded;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final count = order?.itemCount ?? 0;
    final first = order?.items.firstOrNull?.name;
    final summary = [
      '주문 $count개',
      if (first != null) '$first${count > 1 ? ' 외 ${count - 1}개' : ''}',
      if (first == null && (order?.maskedCount ?? 0) > 0)
        '가린 품목 ${order!.maskedCount}개',
    ].join(' · ');
    final colors = Theme.of(context).colorScheme;
    final thumbnail = images.firstOrNull;
    const receipt = Icon(Icons.receipt_long_outlined, size: 20);
    return Material(
      key: const ValueKey('order-scan-line'),
      color: colors.surfaceContainerHighest,
      borderRadius: BorderRadius.circular(DesignTokens.radius12),
      clipBehavior: Clip.antiAlias,
      child: Row(
        children: [
          if (thumbnail != null)
            Padding(
              padding: const EdgeInsets.all(DesignTokens.space8),
              child: Tooltip(
                message: '주문 사진 크게 보기',
                child: Material(
                  color: colors.surface,
                  borderRadius: BorderRadius.circular(DesignTokens.radius8),
                  clipBehavior: Clip.antiAlias,
                  child: Semantics(
                    button: true,
                    child: InkWell(
                      onTap: () => showDialog<void>(
                        context: context,
                        useSafeArea: false,
                        builder: (context) => _OrderScreenshots(images),
                      ),
                      child: SizedBox.square(
                        dimension: DesignTokens.space48,
                        child: Image.memory(
                          thumbnail,
                          fit: BoxFit.cover,
                          cacheWidth: 144,
                          excludeFromSemantics: true,
                          errorBuilder: (_, _, _) => receipt,
                        ),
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
                child: Container(
                  constraints: BoxConstraints(
                    minHeight: thumbnail == null
                        ? DesignTokens.space48
                        : DesignTokens.space48 + 2 * DesignTokens.space8,
                  ),
                  padding: const EdgeInsets.all(DesignTokens.space8),
                  child: Row(
                    spacing: DesignTokens.space8,
                    children: [
                      if (thumbnail == null)
                        const SizedBox.square(
                          dimension: DesignTokens.space32,
                          child: receipt,
                        ),
                      Expanded(
                        child: KoreanText(
                          summary,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                      ),
                      Icon(
                        expanded ? Icons.expand_less : Icons.expand_more,
                        color: colors.onSurfaceVariant,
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

class _F2OrderSummary extends StatelessWidget {
  const _F2OrderSummary({
    required this.order,
    required this.cues,
    required this.images,
    required this.expanded,
    required this.onTap,
  });

  final wire.Episode? order;
  final List<String> cues;
  final List<Uint8List> images;
  final bool expanded;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final episode = order;
    if (episode == null && images.isEmpty) return const SizedBox.shrink();
    final items = episode?.items ?? const <wire.EpisodeItem>[];
    final cuedNames = cues.where(
      (type) => items.any((item) => item.type == type),
    );
    final names = cuedNames.toSet().take(3).toList();
    if (names.isEmpty && items.isNotEmpty) names.add(items.first.name);
    final count = episode?.itemCount;
    final caption = [
      if (count != null) '주문 $count개' else '주문',
      if (names.isNotEmpty)
        '${names.join(', ')}${count != null && count > names.length ? ' 외 ${count - names.length}개' : ''}'
      else if ((episode?.maskedCount ?? 0) > 0)
        '가린 품목 ${episode!.maskedCount}개',
    ].join(' ');
    return Material(
      key: const ValueKey('order-scan-line'),
      color: F2Tokens.surface,
      borderRadius: f2Tile,
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        child: Row(
          children: [
            if (images.firstOrNull case final thumbnail?)
              Tooltip(
                message: '주문 사진 크게 보기',
                child: Semantics(
                  button: true,
                  child: InkWell(
                    focusColor: F2Tokens.nowHalo,
                    borderRadius: f2Tile,
                    onTap: () => showDialog<void>(
                      context: context,
                      useSafeArea: false,
                      builder: (context) => _OrderScreenshots(images),
                    ),
                    child: SizedBox.square(
                      dimension: f2TapSize,
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: ClipRRect(
                          borderRadius: f2Tile,
                          child: Image.memory(
                            thumbnail,
                            width: 32,
                            height: 40,
                            fit: BoxFit.cover,
                            excludeFromSemantics: true,
                            errorBuilder: (_, _, _) => const SizedBox(
                              width: 32,
                              height: 40,
                              child: Icon(
                                Icons.receipt_long_outlined,
                                size: 20,
                                color: F2Tokens.muted,
                              ),
                            ),
                          ),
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
                          child: KoreanText(
                            caption,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: f2Text(
                              F2Tokens.typeSupport,
                              color: expanded ? F2Tokens.ink : F2Tokens.inkSoft,
                              weight: expanded
                                  ? FontWeight.w700
                                  : FontWeight.w600,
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

class _OrderScreenshots extends StatefulWidget {
  const _OrderScreenshots(this.images);

  final List<Uint8List> images;

  @override
  State<_OrderScreenshots> createState() => _OrderScreenshotsState();
}

class _OrderScreenshotsState extends State<_OrderScreenshots> {
  int _index = 0;

  @override
  Widget build(BuildContext context) {
    final count = widget.images.length;
    return Dialog.fullscreen(
      child: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                IconButton(
                  tooltip: '닫기',
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.close),
                ),
                const Expanded(child: KoreanText('주문 사진')),
                if (count > 1) ...[
                  IconButton(
                    tooltip: '이전 사진',
                    onPressed: _index == 0
                        ? null
                        : () => setState(() => _index--),
                    icon: const Icon(Icons.chevron_left),
                  ),
                  KoreanText('${_index + 1} / $count'),
                  IconButton(
                    tooltip: '다음 사진',
                    onPressed: _index == count - 1
                        ? null
                        : () => setState(() => _index++),
                    icon: const Icon(Icons.chevron_right),
                  ),
                ],
              ],
            ),
            Expanded(
              child: InteractiveViewer(
                key: ValueKey(_index),
                child: Image.memory(
                  widget.images[_index],
                  fit: BoxFit.contain,
                  semanticLabel: '주문 사진 ${_index + 1}',
                  errorBuilder: (_, _, _) => const Center(
                    child: Icon(Icons.image_not_supported_outlined),
                  ),
                ),
              ),
            ),
          ],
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
