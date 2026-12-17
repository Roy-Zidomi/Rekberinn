"""Wasit, the AI dispute arbiter service of Rekberin."""

from importlib.metadata import version

# Single source of truth: the version declared in pyproject.toml, read from the installed metadata.
__version__ = version("wasit")

__all__ = ["__version__"]
