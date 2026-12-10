"""Specialist agents. Each one reads only its own input and writes Evidence objects."""

from vericlaim.models import ErrorState


class AgentError(Exception):
    """A specialist could not produce evidence. Carries one of the kit's error states."""

    def __init__(self, state: ErrorState, detail: str):
        super().__init__(f"{state.value}: {detail}")
        self.state = state
        self.detail = detail
