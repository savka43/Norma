from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    SecretStr,
    StringConstraints,
)

from app.core.models import UserRole
from app.core.validation import validate_stored_text

ProfileText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
    AfterValidator(validate_stored_text),
]
AcademicGroup = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(validate_stored_text),
]
Email = Annotated[EmailStr, Field(max_length=254)]


def encodable_password(value: SecretStr) -> SecretStr:
    try:
        value.get_secret_value().encode("utf-8")
    except UnicodeEncodeError:
        raise ValueError("Password contains unsupported Unicode characters") from None
    return value


NewPassword = Annotated[
    SecretStr, Field(min_length=12, max_length=128), AfterValidator(encodable_password)
]


class StudentRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: Email
    password: NewPassword
    full_name: ProfileText
    academic_group: AcademicGroup


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: Email
    password: Annotated[
        SecretStr, Field(min_length=1, max_length=128), AfterValidator(encodable_password)
    ]


class SupervisorBootstrap(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: Email
    password: NewPassword
    full_name: ProfileText
    position: ProfileText
    department: ProfileText


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    email: str
    full_name: str
    role: UserRole
    academic_group: str | None
    position: str | None
    department: str | None
    created_at: datetime
