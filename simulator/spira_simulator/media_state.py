"""Private, per-World state for simulator device services."""

from pathlib import Path

from spira_contracts.plan import Plan


def media_directory(db: Path) -> Path:
    return db.with_name(f"{db.name}.media")


def prepare_directory(directory: Path):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / ".gitignore").write_text("*\n", encoding="utf-8")


def plan_texts(plans: list[Plan], devices: set[str], command: str):
    for plan in plans:
        cancelled = {task.task_id for task in plan.cancelled}
        for task in plan.tasks:
            if task.task_id in cancelled:
                continue
            for action in task.actions:
                if action.cmd == command and action.device in devices and isinstance(action.value, str):
                    yield action.value
