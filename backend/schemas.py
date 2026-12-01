from typing import Literal, Optional
from urllib.parse import urlparse
from pydantic import BaseModel, Field, field_validator

ALLOWED_QUREO_HOSTS = ("qureo.jp", "qureo.education", "qureo.tech")


def is_allowed_qureo_url(url: str) -> bool:
    if not url:
        return False
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return False
        host = (parsed.hostname or "").lower()
        return any(host == d or host.endswith(f".{d}") for d in ALLOWED_QUREO_HOSTS)
    except Exception:
        return False


class AgentControlRequest(BaseModel):
    action: Literal["start", "pause", "resume", "stop"]


class PositionUpdateRequest(BaseModel):
    startingChapter: int = Field(ge=1, le=100)
    stoppingChapter: Optional[int] = Field(default=None, ge=1, le=100)
    startingLesson: int = Field(ge=1, le=100)
    currentChapter: int = Field(ge=1, le=100)
    currentLesson: int = Field(ge=1, le=100)


class ChapterCreateRequest(BaseModel):
    chapterNumber: int = Field(ge=1, le=100)
    title: Optional[str] = Field(default=None, max_length=160)


class LessonCreateRequest(BaseModel):
    chapterNumber: int = Field(ge=1, le=100)
    lessonNumber: int = Field(ge=1, le=100)
    title: Optional[str] = Field(default=None, max_length=160)
    status: Literal["pending", "in_progress", "completed"] = "pending"


class LessonCompleteRequest(BaseModel):
    chapterNumber: int = Field(ge=1, le=100)
    lessonNumber: int = Field(ge=1, le=100)
    questionId: Optional[int] = Field(default=None, ge=1)
    summary: str = Field(default="", max_length=400)


class PracticeAnalyzeRequest(BaseModel):
    chapterNumber: Optional[int] = Field(default=None, ge=1, le=100)
    lessonNumber: Optional[int] = Field(default=None, ge=1, le=100)
    questionText: str = Field(min_length=4, max_length=12000)
    sourceUrl: str = Field(default="", max_length=500)
    codeToTest: Optional[str] = Field(default=None, max_length=12000)
    editorCode: Optional[str] = Field(default=None, max_length=12000)
    language: Literal["python", "javascript"] = "python"
    nextLessonUrl: Optional[str] = Field(default=None, max_length=500)
    nextLessonLabel: Optional[str] = Field(default=None, max_length=200)


class ConfirmNextRequest(BaseModel):
    userConfirmed: bool = False
    chapterNumber: Optional[int] = Field(default=None, ge=1, le=100)
    lessonNumber: Optional[int] = Field(default=None, ge=1, le=100)
    questionId: Optional[int] = Field(default=None, ge=1)
    summary: str = Field(default="", max_length=400)
    nextLessonUrl: Optional[str] = Field(default=None, max_length=500)
    advanceToNextChapter: bool = False


class SandboxTestRequest(BaseModel):
    code: str = Field(min_length=1, max_length=12000)
    language: Literal["python", "javascript"] = "python"
    stdin: str = Field(default="", max_length=2000)


class AISettingsRequest(BaseModel):
    aiProvider: Optional[Literal["OpenRouter", "Google Gemini"]] = None
    apiKey: Optional[str] = Field(default=None, max_length=300)
    clearApiKey: bool = False
    selectedModel: Optional[str] = Field(default=None, max_length=160)
    freeModelsOnly: Optional[bool] = None
    dailyRequestLimit: Optional[int] = Field(default=None, ge=0)


class ExtensionMessage(BaseModel):
    type: Literal[
        "hello",
        "tab_update",
        "extracted_content",
        "pause",
        "resume",
        "disconnect",
        "heartbeat",
    ]
    extensionVersion: Optional[str] = Field(default=None, max_length=32)
    tabUrl: Optional[str] = Field(default="", max_length=500)
    tabTitle: Optional[str] = Field(default="", max_length=300)
    lessonTitle: Optional[str] = Field(default=None, max_length=200)
    chapterNumber: Optional[int] = Field(default=None, ge=1, le=100)
    lessonNumber: Optional[int] = Field(default=None, ge=1, le=100)
    questionText: Optional[str] = Field(default=None, max_length=12000)
    lessonText: Optional[str] = Field(default=None, max_length=12000)
    editorCode: Optional[str] = Field(default=None, max_length=12000)
    detectedLanguage: Optional[Literal["python", "javascript"]] = None
    nextLessonUrl: Optional[str] = Field(default=None, max_length=500)
    nextLessonLabel: Optional[str] = Field(default=None, max_length=200)
    isExamWarning: bool = False
    userConfirmed: bool = False
    requestId: Optional[str] = Field(default=None, max_length=64)

    @field_validator("tabUrl", "nextLessonUrl")
    @classmethod
    def check_url_scheme(cls, value: Optional[str]) -> str:
        if not value:
            return ""
        parsed = urlparse(value)
        if parsed.scheme and parsed.scheme not in ("http", "https", "chrome", "about"):
            raise ValueError("Unsupported URL scheme")
        return value
