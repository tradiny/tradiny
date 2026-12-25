# This software is licensed under a dual-license model:
# 1. Under the Affero General Public License (AGPL) for open-source use.
# 2. With additional terms tailored to individual users (e.g., traders and investors):
#
#    - Individual users may use this software for personal profit (e.g., trading/investing)
#      without releasing proprietary strategies.
#
#    - Redistribution, public tools, or commercial use require compliance with AGPL
#      or a commercial license. Contact: license@tradiny.com
#
# For full details, see the LICENSE.md file in the root directory of this project.

from __future__ import annotations

from typing import Any, Awaitable, Callable

import openai
from openai import AsyncOpenAI
from openai.types.chat import (
    ChatCompletionMessageParam,
    ChatCompletionSystemMessageParam,
    ChatCompletionUserMessageParam,
    ChatCompletionAssistantMessageParam,
    ChatCompletionContentPartTextParam,
    ChatCompletionContentPartImageParam,
    ChatCompletionChunk,
)
from openai.types.chat.chat_completion_content_part_image_param import ImageURL

from config import Config
from security import LimitedSizeDict, register_request, is_request_allowed

import logging

openai.api_key = Config.OPENAI_API_KEY

# A streaming callback that receives each assistant chunk and returns whatever
# the caller wants to do with it (router.py uses it to push websocket frames).
ChunkCallback = Callable[[str], Awaitable[None]]


def _chunk_content(chunk: ChatCompletionChunk) -> str | None:
    """Extract the text content from a streaming chat completion chunk."""
    if chunk.choices and chunk.choices[0].delta.content is not None:
        return chunk.choices[0].delta.content
    return None


max_size = 1000
conversations: LimitedSizeDict[str, list[ChatCompletionMessageParam]] = LimitedSizeDict(max_size)
ip_requests: LimitedSizeDict[str, list[float]] = LimitedSizeDict(max_size)


async def query(
    client_ip: str,
    conversation_id: str | None,
    system_content: str | None,
    user_content: str,
    img: str | None,
    model: str = "gpt-5.1",
    max_tokens: int = 64,
    on_chunk: ChunkCallback | None = None,
) -> None:
    if not is_request_allowed(
        Config.MAX_OPENAI_REQUESTS_PER_IP_PER_HOUR, ip_requests, client_ip
    ):
        logging.info(f"Too many requests: {client_ip}")
        if on_chunk is not None:
            await on_chunk("Error: Too many requests.")
        return

    if client_ip not in Config.WHITELIST_IP:
        register_request(ip_requests, client_ip)

    client = AsyncOpenAI()
    conv_id = conversation_id if conversation_id is not None else ""

    messages: list[ChatCompletionMessageParam] = []
    if system_content is not None:
        system_msg: ChatCompletionSystemMessageParam = {
            "role": "system",
            "content": system_content,
        }
        messages.append(system_msg)

    text_part: ChatCompletionContentPartTextParam = {
        "type": "text",
        "text": user_content,
    }
    image_part: ChatCompletionContentPartImageParam = {
        "type": "image_url",
        "image_url": ImageURL(url=img or "", detail="high"),
    }
    user_msg: ChatCompletionUserMessageParam = {
        "role": "user",
        "content": [text_part, image_part],
    }
    messages.append(user_msg)

    conversations[conv_id] = messages

    try:
        response = await client.chat.completions.create(
            model=model,
            messages=messages,
            # max_tokens=max_tokens, # not supported for gpt-5.1
            temperature=0,
            top_p=1,
            stream=True,  # Enable streaming mode
        )

        assistant_message_content = ""

        async for chunk in response:
            if on_chunk:
                content = _chunk_content(chunk)
                if content is not None:
                    assistant_message_content += content
                    await on_chunk(content)

        if assistant_message_content:
            assistant_msg: ChatCompletionAssistantMessageParam = {
                "role": "assistant",
                "content": assistant_message_content,
            }
            conversations[conv_id].append(assistant_msg)
    except Exception as e:
        logging.error(f"Error: {e}")
        if on_chunk is not None:
            await on_chunk(f"Error: {e}")
        return


async def query_reply(
    client_ip: str,
    conversation_id: str | None,
    user_content: str,
    model: str = "gpt-5.1",
    max_tokens: int = 64,
    on_chunk: ChunkCallback | None = None,
) -> None:

    if not is_request_allowed(
        Config.MAX_OPENAI_REQUESTS_PER_IP_PER_HOUR, ip_requests, client_ip
    ):
        logging.info(f"Too many requests: {client_ip}")
        if on_chunk is not None:
            await on_chunk("Too many requests.")
        return

    if client_ip not in Config.WHITELIST_IP:
        register_request(ip_requests, client_ip)

    client = AsyncOpenAI()
    conv_id = conversation_id if conversation_id is not None else ""

    messages: list[ChatCompletionMessageParam] = conversations[conv_id]

    user_msg: ChatCompletionUserMessageParam = {
        "role": "user",
        "content": [{"type": "text", "text": user_content}],
    }
    messages.append(user_msg)

    try:
        response = await client.chat.completions.create(
            model=model,
            messages=messages,
            # max_tokens=max_tokens, # not supported for gpt-5.1
            temperature=0,
            top_p=1,
            stream=True,  # Enable streaming mode
        )

        assistant_message_content = ""

        async for chunk in response:
            if on_chunk:
                content = _chunk_content(chunk)
                if content is not None:
                    assistant_message_content += content
                    await on_chunk(content)

        if assistant_message_content:
            assistant_msg: ChatCompletionAssistantMessageParam = {
                "role": "assistant",
                "content": assistant_message_content,
            }
            conversations[conv_id].append(assistant_msg)

    except Exception as e:
        logging.error(f"Error: {e}")
        if on_chunk is not None:
            await on_chunk(f"Error: {e}")
        return
