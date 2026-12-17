"""Service configuration read from environment variables.

The variable names follow the "Variabel lingkungan" section of docs/02-ARSITEKTUR.md.
"""

from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

# LOG_LEVEL is shared with the TypeScript services, which hand it to pino unchanged,
# so the accepted values are pino's level names.
type LogLevel = Literal["fatal", "error", "warn", "info", "debug", "trace", "silent"]


class Settings(BaseSettings):
    """Environment of the Wasit service. Grows with each phase.

    Every field has a default, so the service also starts when no variable is set.
    An invalid value raises a validation error, which stops the process at start-up.
    """

    # A blank value (`KEY=`) counts as unset and falls back to the default.
    model_config = SettingsConfigDict(env_ignore_empty=True, frozen=True)

    log_level: LogLevel = "info"
    # The connection string carries the database password. SecretStr masks it in reprs, so it
    # cannot end up in a log line or a traceback by accident; read it with `.get_secret_value()`.
    database_url: SecretStr | None = None
