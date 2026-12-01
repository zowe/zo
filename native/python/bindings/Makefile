# Makefile for building Python bindings for zo

# Default target
all: build

# Environment variables for z/OS compatibility
_SWIG_ENV= \
	export _BPXK_AUTOCVT=ON; \
	export CC=ibm-clang64; \
	export CXX=ibm-clang++64; \
	export _CEE_RUNOPTS="FILETAG(AUTOCVT,AUTOTAG) POSIX(ON)" ; \
	export _CC_CCMODE=1; \
	export _CXX_CCMODE=1; \
	export _C89_CCMODE=1; \
	export _CC_EXTRA_ARGS=1; \
	export _CXX_EXTRA_ARGS=1; \
	export _C89_EXTRA_ARGS=1;

# Determine SWIG path and directory
_SWIG_LIB = \
	if [ -n "$$SWIG_LIB" ]; then \
		export SWIG_LIB="$$SWIG_LIB"; \
	elif SWIGLIB_PATH=$$(swig -swiglib 2>/dev/null) && [ -d "$$SWIGLIB_PATH" ]; then \
		export SWIG_LIB="$$SWIGLIB_PATH"; \
	else \
		export SWIG_LIB="$$(dirname $$(type swig | awk '{print $$NF}'))/swig_lib"; \
	fi;

SWIG=$(_SWIG_ENV) $(_SWIG_LIB) swig
PYTHON=python
BUILD_VENV=.cache/build-venv
VENV_PYTHON=$(BUILD_VENV)/bin/python
WHEEL_ARGS=

PYTHON_OBJS = build-out/zdsm.o build-out/zjbm.o build-out/zutm.o build-out/zutm31.o \
	build-out/zam.o build-out/zam24.o build-out/zutcall24.o

# Install requirements-build.txt in a build venv before invoking this target.
wheel: swig-wrappers
	$(MAKE) -DBuildType=$(BuildType) -c ../../c build-out $(PYTHON_OBJS)
	$(_SWIG_ENV) $(PYTHON) package_wheel.py $(WHEEL_ARGS)

# Generate SWIG wrappers
swig-wrappers:
	@echo '\nGenerating SWIG wrappers'
	$(SWIG) -python -c++ zusf_py.i
	$(SWIG) -python -c++ zjb_py.i
	$(SWIG) -python -c++ zds_py.i
	$(SWIG) -python -c++ zkr_py.i

# Build Python extensions
build: python-objects $(BUILD_VENV)/.ready swig-wrappers
	@echo '\nBuilding Python extensions'
	$(_SWIG_ENV) $(VENV_PYTHON) setup.py build_ext

$(BUILD_VENV)/.ready: requirements-build.txt
	$(PYTHON) -m venv --clear $(BUILD_VENV)
	iconv -f IBM-1047 -t UTF-8 requirements-build.txt > $(BUILD_VENV)/requirements-build.txt
	chtag -t -c UTF-8 $(BUILD_VENV)/requirements-build.txt
	$(VENV_PYTHON) -m pip install -r $(BUILD_VENV)/requirements-build.txt
	touch $@

# Build specific modules only
build-zusf: python-objects $(BUILD_VENV)/.ready
	@echo '\nBuilding zusf_py module only'
	$(SWIG) -python -c++ zusf_py.i
	$(_SWIG_ENV) ZBIND_MODULES=zusf $(VENV_PYTHON) setup.py build_ext

build-zds: python-objects $(BUILD_VENV)/.ready
	@echo '\nBuilding zds_py module only'
	$(SWIG) -python -c++ zds_py.i
	$(_SWIG_ENV) ZBIND_MODULES=zds $(VENV_PYTHON) setup.py build_ext

build-zjb: python-objects $(BUILD_VENV)/.ready
	@echo '\nBuilding zjb_py module only'
	$(SWIG) -python -c++ zjb_py.i
	$(_SWIG_ENV) ZBIND_MODULES=zjb $(VENV_PYTHON) setup.py build_ext

build-zkr: python-objects $(BUILD_VENV)/.ready
	@echo '\nBuilding zkr_py module only'
	$(SWIG) -python -c++ zkr_py.i
	$(_SWIG_ENV) ZBIND_MODULES=zkr $(VENV_PYTHON) setup.py build_ext

# Build the Metal C objects and the shared library used by regular bindings.
python-objects:
	$(MAKE) -DBuildType=$(BuildType) -c ../../c libzut.so $(PYTHON_OBJS)

help:
	@echo "Available targets:"
	@echo "  all           - Build all modules"
	@echo "  build         - Build all modules and native prerequisites"
	@echo "  swig-wrappers - Generate SWIG wrappers"
	@echo "  build-zusf    - Build zusf_py module only"
	@echo "  build-zds     - Build zds_py module only"
	@echo "  build-zjb     - Build zjb_py module only"
	@echo "  build-zkr     - Build zkr_py module only"
	@echo "  clean         - Clean generated files"
	@echo "  wheel         - Build one z/OS ABI3 wheel using the shared Python baseline"
	@echo "  help          - Show this help message"

# Clean generated files
clean:
	@echo '\nCleaning generated files'
	rm -f *.cxx
	rm -f *.x
	rm -f *.o
	rm -f *.so
	rm -f *.py[co]
	rm -rf build/
	rm -rf $(BUILD_VENV)

.PHONY: all help swig-wrappers python-objects build clean build-zusf build-zds build-zjb build-zkr wheel
