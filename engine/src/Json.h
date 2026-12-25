#pragma once

#include <juce_core/juce_core.h>

namespace kb
{

// Small helpers over juce::var for the newline-delimited JSON protocol.
namespace json
{
    inline juce::var object()
    {
        return juce::var (new juce::DynamicObject());
    }

    inline juce::var& set (juce::var& obj, const juce::Identifier& key, const juce::var& value)
    {
        if (auto* o = obj.getDynamicObject())
            o->setProperty (key, value);

        return obj;
    }

    inline bool has (const juce::var& obj, const juce::Identifier& key)
    {
        if (auto* o = obj.getDynamicObject())
            return o->hasProperty (key);

        return false;
    }

    inline double num (const juce::var& obj, const juce::Identifier& key, double fallback = 0.0)
    {
        const auto& v = obj[key];
        return (v.isDouble() || v.isInt() || v.isInt64()) ? (double) v : fallback;
    }

    inline int integer (const juce::var& obj, const juce::Identifier& key, int fallback = 0)
    {
        const auto& v = obj[key];
        return (v.isDouble() || v.isInt() || v.isInt64()) ? (int) v : fallback;
    }

    inline bool flag (const juce::var& obj, const juce::Identifier& key, bool fallback = false)
    {
        const auto& v = obj[key];
        return v.isBool() ? (bool) v : fallback;
    }

    inline juce::String str (const juce::var& obj, const juce::Identifier& key, const juce::String& fallback = {})
    {
        const auto& v = obj[key];
        return v.isString() ? v.toString() : fallback;
    }

    inline const juce::Array<juce::var>& array (const juce::var& obj, const juce::Identifier& key)
    {
        static const juce::Array<juce::var> empty;

        if (auto* a = obj[key].getArray())
            return *a;

        return empty;
    }

    inline juce::String stringify (const juce::var& v)
    {
        return juce::JSON::toString (v, juce::JSON::FormatOptions{}.withSpacing (juce::JSON::Spacing::none));
    }

    inline juce::var pair (double a, double b)
    {
        juce::Array<juce::var> arr { a, b };
        return juce::var (arr);
    }
} // namespace json

} // namespace kb
