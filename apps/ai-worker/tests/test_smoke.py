"""Smoke tests ensuring the ai-worker package modules import cleanly."""

import importlib

import pytest

APP_MODULES = [
    "app",
    "app.config",
    "app.jobs",
    "app.jobs.cleanup",
    "app.jobs.push",
    "app.jobs.sweep",
    "app.main",
    "app.outbox",
    "app.pipeline",
    "app.schemas",
    "app.stages",
    "app.stages.analyze",
    "app.stages.decide",
    "app.stages.gate",
    "app.storage",
    "app.worker",
]


@pytest.mark.parametrize("module_name", APP_MODULES)
def test_app_module_imports(module_name: str) -> None:
    module = importlib.import_module(module_name)
    assert module.__name__ == module_name
