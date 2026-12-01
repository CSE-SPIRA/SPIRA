import 'dart:typed_data';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../contracts.dart' as wire;
import '../f2_tokens.g.dart';
import '../korean_text.dart';
import 'f2_style.dart';
import 'labels.dart';

bool showingOrderIntake(wire.Episode? order, bool processing) {
  final status = order?.status;
  return processing &&
      (status == null ||
          status == wire.EpisodeStatus.RECEIVED ||
          status == wire.EpisodeStatus.READING ||
          (status != wire.EpisodeStatus.CLOSED && order!.cardIds.isNotEmpty));
}

class OrderExtraction extends StatelessWidget {
  const OrderExtraction({
    super.key,
    required this.episode,
    required this.images,
    required this.received,
    required this.rationale,
    required this.processing,
    required this.expanded,
    required this.cues,
    required this.onOpenPhoto,
    required this.photoHeight,
  });

  final wire.Episode? episode;
  final List<Uint8List> images;
  final bool received;
  final wire.Rationale? rationale;
  final bool processing;
  final bool expanded;
  final Set<String> cues;
  final ValueChanged<int> onOpenPhoto;
  final double photoHeight;

  @override
  Widget build(BuildContext context) {
    final order = episode;
    final status = order?.status;
    if (showingOrderIntake(order, processing)) {
      final still =
          MediaQuery.disableAnimationsOf(context) ||
          MediaQuery.reduceMotionOf(context);
      return Column(
        key: const ValueKey('order-progress'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 8, bottom: 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 12,
              children: [
                Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: f2LeadWidth),
                    child: Semantics(
                      liveRegion: true,
                      child: KoreanText(
                        (status == null ||
                                    status == wire.EpisodeStatus.RECEIVED) &&
                                received
                            ? '받았어요'
                            : '주문 분석 중',
                        style: _orderLead(),
                      ),
                    ),
                  ),
                ),
                _StagedProgress(
                  target: _analysisStage(order, rationale),
                  still: still,
                ),
              ],
            ),
          ),
          if (images.isNotEmpty)
            OrderPhotos(images: images, maxHeight: photoHeight),
        ],
      );
    }

    if (status == wire.EpisodeStatus.READ_FAILED) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 12,
        children: [
          KoreanText('읽지 못했어요. 다시 보내 주세요', style: _orderLead()),
          if (images.isNotEmpty)
            OrderThumbnails(images: images, onTap: onOpenPhoto),
        ],
      );
    }
    if (order == null || status == wire.EpisodeStatus.RECEIVED) {
      return const SizedBox.shrink();
    }
    final noCard =
        !expanded &&
        order.cardIds.isEmpty &&
        (status == wire.EpisodeStatus.JUDGED ||
            status == wire.EpisodeStatus.CLOSED);
    final guidance = OrderGuidance(episode: order);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 14,
      children: [
        if (noCard) ...[
          KoreanText(
            order.itemTasks.isNotEmpty ? '안내만 띄워 뒀어요' : '이번엔 준비할 게 없어요',
            style: _orderLead(),
          ),
          if (order.itemTasks.isNotEmpty) guidance,
        ],
        OrderItems(episode: order, expanded: expanded, cues: cues),
        if (!noCard && order.itemTasks.isNotEmpty) guidance,
        if (images.isNotEmpty)
          OrderThumbnails(images: images, onTap: onOpenPhoto),
      ],
    );
  }
}

/// How far the Server's analysis has come, from what the App can see: received, items read (S1), intent
/// found (S2-S3), card issued (S4-S5).
double _analysisStage(wire.Episode? order, wire.Rationale? rationale) {
  if (order != null && order.cardIds.isNotEmpty) return 1;
  if (rationale?.intents.isNotEmpty ?? false) return .7;
  if (order != null && (order.items.isNotEmpty || order.itemCount > 0)) {
    return .4;
  }
  return .15;
}

/// A bar that fills stage by stage with the Server's results. Between results it creeps toward the next stage
/// without reaching it, so it never stalls and never runs ahead. With reduced motion it only steps.
class _StagedProgress extends StatelessWidget {
  const _StagedProgress({required this.target, required this.still});

  final double target;
  final bool still;

  static const _stages = [.15, .4, .7, 1.0];

  @override
  Widget build(BuildContext context) {
    final next = _stages.firstWhere((stage) => stage > target, orElse: () => 1);
    final gap = target >= 1 ? 0.0 : (next - target - .04).clamp(0.0, 1.0);
    Widget bar(double value, {Key? key}) {
      final fraction = value.clamp(0.0, 1.0);
      return Semantics(
        label: '주문 분석 응답 대기',
        value: '${(fraction * 100).round()}%',
        child: SizedBox(
          key: key,
          height: 6,
          child: LayoutBuilder(
            builder: (context, dimensions) => Stack(
              clipBehavior: Clip.none,
              fit: StackFit.expand,
              children: [
                const Center(child: ReceiptRule()),
                FractionallySizedBox(
                  alignment: Alignment.centerLeft,
                  widthFactor: fraction,
                  child: const DecoratedBox(
                    decoration: BoxDecoration(
                      color: reviewOrange,
                      borderRadius: f2Round,
                    ),
                  ),
                ),
                Positioned(
                  left: (dimensions.maxWidth * fraction - 9).clamp(
                    -9.0,
                    dimensions.maxWidth - 9,
                  ),
                  top: -6,
                  child: const DecoratedBox(
                    decoration: BoxDecoration(
                      color: reviewOrange,
                      shape: BoxShape.circle,
                    ),
                    child: SizedBox.square(
                      dimension: 18,
                      child: Icon(
                        Icons.chevron_right,
                        size: 15,
                        color: reviewPaper,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return Row(
      spacing: 10,
      children: [
        const _RouteEndpoint(icon: Icons.inventory_2_outlined, start: true),
        Expanded(
          child: still
              ? bar(target, key: const ValueKey('order-progress-track'))
              : TweenAnimationBuilder<double>(
                  key: const ValueKey('order-progress-bar'),
                  tween: Tween(end: target),
                  duration: const Duration(milliseconds: 500),
                  curve: Curves.easeOut,
                  builder: (context, base, _) => TweenAnimationBuilder<double>(
                    key: ValueKey(target),
                    tween: Tween(begin: 0, end: gap),
                    duration: const Duration(seconds: 25),
                    curve: Curves.easeOutCubic,
                    builder: (context, creep, _) => bar(base + creep),
                  ),
                ),
        ),
        const _RouteEndpoint(icon: Icons.home_outlined),
      ],
    );
  }
}

class _RouteEndpoint extends StatelessWidget {
  const _RouteEndpoint({required this.icon, this.start = false});

  final IconData icon;
  final bool start;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: DecoratedBox(
      decoration: BoxDecoration(
        color: start ? const Color(0xFFF9DDCB) : const Color(0xFFF6E9DE),
        borderRadius: const BorderRadius.all(Radius.circular(10)),
      ),
      child: SizedBox.square(
        dimension: 34,
        child: Icon(
          icon,
          size: 20,
          color: start ? reviewInk : F2Tokens.inkSoft,
        ),
      ),
    ),
  );
}

TextStyle _orderLead() => f2Text(
  F2Tokens.typeHero,
  weight: FontWeight.w800,
  height: 1.2,
  tracking: -.04,
);

class OrderPhotos extends StatefulWidget {
  const OrderPhotos({super.key, required this.images, this.maxHeight = 420});

  final List<Uint8List> images;
  final double maxHeight;

  @override
  State<OrderPhotos> createState() => _OrderPhotosState();
}

class _OrderPhotosState extends State<OrderPhotos> {
  int _shown = 0;

  @override
  Widget build(BuildContext context) {
    final images = widget.images;
    final shown = _shown < images.length ? _shown : 0;
    return Column(
      key: const ValueKey('order-photos'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        Stack(
          children: [
            SizedBox(
              height: widget.maxHeight,
              child: Container(
                key: const ValueKey('order-photo-main'),
                width: double.infinity,
                decoration: BoxDecoration(
                  color: const Color(0xFFFFFEFA),
                  borderRadius: f2Tile,
                  border: Border.all(color: reviewLine),
                ),
                clipBehavior: Clip.antiAlias,
                child: Image.memory(
                  images[shown],
                  width: double.infinity,
                  fit: BoxFit.contain,
                  semanticLabel: '보낸 사진 ${shown + 1}',
                  errorBuilder: (_, _, _) => const SizedBox(
                    height: 120,
                    child: Icon(
                      Icons.image_not_supported_outlined,
                      color: F2Tokens.muted,
                    ),
                  ),
                ),
              ),
            ),
            if (images.length > 1)
              Positioned(
                top: 10,
                right: 10,
                child: DecoratedBox(
                  decoration: const BoxDecoration(
                    color: F2Tokens.night,
                    borderRadius: f2Round,
                  ),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 9,
                      vertical: 3,
                    ),
                    child: KoreanText(
                      '${shown + 1}/${images.length}',
                      style: f2Text(
                        F2Tokens.typeAside,
                        color: F2Tokens.paper,
                        weight: FontWeight.w700,
                        numbers: true,
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
        if (images.length > 1)
          OrderThumbnails(
            images: images,
            selected: shown,
            onTap: (index) => setState(() => _shown = index),
          ),
      ],
    );
  }
}

class OrderPicture extends StatelessWidget {
  const OrderPicture(
    this.image, {
    super.key,
    this.width = double.infinity,
    this.height,
    this.label,
    this.thumbnail = false,
    this.dark = false,
  });

  final Uint8List image;
  final double width;
  final double? height;
  final String? label;
  final bool thumbnail;
  final bool dark;

  @override
  Widget build(BuildContext context) => Container(
    width: width,
    height: height,
    decoration: BoxDecoration(
      color: dark ? F2Tokens.night : F2Tokens.surface,
      borderRadius: f2Tile,
      border: Border.all(color: dark ? F2Tokens.nightControl : F2Tokens.line),
    ),
    alignment: Alignment.center,
    clipBehavior: Clip.antiAlias,
    child: Image.memory(
      image,
      fit: thumbnail ? BoxFit.cover : BoxFit.contain,
      width: double.infinity,
      height: double.infinity,
      cacheWidth: thumbnail ? 160 : null,
      semanticLabel: label,
      excludeFromSemantics: label == null,
      errorBuilder: (_, _, _) => Icon(
        Icons.image_not_supported_outlined,
        color: dark ? F2Tokens.controlIdle : F2Tokens.muted,
      ),
    ),
  );
}

class OrderThumbnails extends StatelessWidget {
  const OrderThumbnails({
    super.key,
    required this.images,
    required this.onTap,
    this.selected,
  });

  final List<Uint8List> images;
  final ValueChanged<int> onTap;
  final int? selected;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 5,
    runSpacing: 5,
    children: [
      for (final (index, image) in images.indexed)
        Semantics(
          button: true,
          selected: selected == null ? null : selected == index,
          label: '사진 ${index + 1} 보기',
          child: InkWell(
            borderRadius: f2Tile,
            onTap: () => onTap(index),
            child: SizedBox.square(
              dimension: f2TapSize,
              child: Center(
                child: Container(
                  decoration: BoxDecoration(
                    borderRadius: f2Tile,
                    border: Border.all(
                      color: selected == index
                          ? F2Tokens.ink
                          : Colors.transparent,
                      width: 2,
                    ),
                  ),
                  child: OrderPicture(
                    image,
                    width: 32,
                    height: 40,
                    thumbnail: true,
                  ),
                ),
              ),
            ),
          ),
        ),
    ],
  );
}

class OrderItems extends StatelessWidget {
  const OrderItems({
    super.key,
    required this.episode,
    this.showHeading = true,
    this.expanded = false,
    this.cues = const {},
  });

  final wire.Episode episode;
  final bool showHeading;
  final bool expanded;
  final Set<String> cues;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (showHeading)
        Padding(
          padding: EdgeInsets.only(bottom: expanded ? 12 : 6),
          child: KoreanText(
            '품목 ${episode.itemCount}개',
            style: expanded
                ? _orderLead()
                : f2Text(
                    F2Tokens.typeSupport,
                    color: F2Tokens.inkSoft,
                    weight: FontWeight.w700,
                  ),
          ),
        ),
      const Divider(height: 1, color: F2Tokens.line),
      for (final item in [
        for (final type in cues)
          ...episode.items.where((item) => item.type == type),
        ...episode.items.where((item) => !cues.contains(item.type)),
      ]) ...[
        Padding(
          padding: EdgeInsets.symmetric(vertical: showHeading ? 8 : 6),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            spacing: 10,
            children: [
              Expanded(
                child: KoreanText(
                  item.name,
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: showHeading ? F2Tokens.ink : F2Tokens.inkSoft,
                    weight: cues.contains(item.type)
                        ? FontWeight.w700
                        : FontWeight.w500,
                  ),
                ),
              ),
              if (item.qty case final quantity?)
                KoreanText(
                  '$quantity개',
                  style: f2Text(
                    F2Tokens.typeSupport,
                    color: F2Tokens.muted,
                    weight: FontWeight.w700,
                    numbers: true,
                  ),
                ),
            ],
          ),
        ),
        const Divider(height: 1, color: F2Tokens.line),
      ],
      if (episode.maskedCount > 0)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: KoreanText(
            '가린 품목 ${episode.maskedCount}개',
            style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
          ),
        ),
    ],
  );
}

class OrderGuidance extends StatelessWidget {
  const OrderGuidance({super.key, required this.episode});

  final wire.Episode episode;

  @override
  Widget build(BuildContext context) {
    final tasks = <String, List<wire.ItemTaskElement>>{};
    for (final task in episode.itemTasks) {
      tasks.putIfAbsent(task.item, () => []).add(task);
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        for (final item in episode.items)
          for (final task in tasks.remove(item.type) ?? const [])
            _ItemGuidance(task),
      ],
    );
  }
}

class _ItemGuidance extends StatelessWidget {
  const _ItemGuidance(this.task);

  final wire.ItemTaskElement task;

  @override
  Widget build(BuildContext context) {
    final kind = switch (task.kind) {
      wire.NoticeKind.STORAGE => '냉장고에 보관 안내',
      wire.NoticeKind.PREP => '냉장고에 손질 안내',
      null => '품목 안내',
    };
    final state = switch (task.state) {
      wire.LineState.SCHEDULED => '택배가 들어오면 보여 드려요',
      wire.LineState.DONE => '냉장고에 띄웠어요',
      _ => lineLabel(task.state),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: const BoxDecoration(
        color: F2Tokens.surface,
        borderRadius: f2Tile,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 5,
        children: [
          KoreanText.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: task.item,
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
                TextSpan(text: ' $kind'),
              ],
            ),
            style: f2Text(F2Tokens.typeSupport, tracking: -.01),
          ),
          if (task.text case final text? when text.isNotEmpty)
            KoreanText(
              text,
              style: f2Text(
                F2Tokens.typeSupport,
                weight: FontWeight.w600,
                height: 1.48,
              ),
            ),
          KoreanText(
            state,
            style: f2Text(F2Tokens.typeSupport, color: F2Tokens.muted),
          ),
        ],
      ),
    );
  }
}
